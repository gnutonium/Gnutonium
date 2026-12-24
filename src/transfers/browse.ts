import net from "node:net";
import zlib from "node:zlib";
import type { PeerConnection as Peer } from "../connections/types";
import { DEFAULT_USER_AGENT, HEADER_LEN, TYPE } from "../const";
import { parsePeer } from "../shared";
import { socketCanEnd } from "../transport/socket_utils";
import { buildHeader, encodeQueryHit, parseHeader } from "../wire/codec";
import { hasToken } from "../wire/handshake";
import { parseHttpHeaders } from "../wire/http";
import {
  MAX_BROWSE_HOST_BODY_BYTES,
  requestBrowseResponse,
} from "./browse_response";
import type { TransferService } from "./service";
import type { ExistingGetRequest } from "./session_types";

const BROWSE_HOST_ACCEPT = "application/x-gnutella-packets";
const BROWSE_HOST_DESCRIPTOR_ID = Buffer.alloc(16, 0);
const BROWSE_HOST_BATCH_SIZE = 16;
const BROWSE_HOST_TIMEOUT_MESSAGE = "browse host timeout";

type BrowseTarget = {
  peer: Peer;
  host: string;
  port: number;
};

function acceptsBrowseHostQhits(request: ExistingGetRequest): boolean {
  const accept = request.headers["accept"];
  if (!accept) return false;
  return accept.split(",").some((part) => {
    const mediaType = part.split(";", 1)[0]?.trim().toLowerCase();
    return mediaType === BROWSE_HOST_ACCEPT;
  });
}

function buildBrowseHostResponse(
  statusLine: string,
  extraHeaders: string[] = [],
): string {
  return [
    statusLine,
    `Server: ${DEFAULT_USER_AGENT}`,
    ...extraHeaders,
    "X-Features: browse/1.0",
    "Connection: close",
    "",
    "",
  ].join("\r\n");
}

function mediaTypeOf(value: string | undefined): string | undefined {
  return value?.split(";", 1)[0]?.trim().toLowerCase();
}

function peerAddressMatches(
  peerSpec: string | undefined,
  host: string,
  port: number,
): boolean {
  const parsed = parsePeer(peerSpec || "");
  return !!parsed && parsed.host === host && parsed.port === port;
}

function peerMatchesBrowseAddress(
  peer: Peer,
  host: string,
  port: number,
): boolean {
  const fromListenIp = peer.capabilities.listenIp;
  if (
    fromListenIp &&
    fromListenIp.host === host &&
    fromListenIp.port === port
  ) {
    return true;
  }

  return (
    peerAddressMatches(peer.dialTarget, host, port) ||
    peerAddressMatches(peer.remoteLabel, host, port)
  );
}

function syntheticBrowsePeer(host: string, port: number): Peer {
  return {
    key: `${host}:${port}`,
    socket: new net.Socket(),
    buf: Buffer.alloc(0),
    outbound: true,
    remoteLabel: `${host}:${port}`,
    dialTarget: `${host}:${port}`,
    role: "leaf",
    capabilities: {
      version: "0.6",
      headers: {},
      supportsGgep: false,
      supportsPongCaching: false,
      supportsBye: false,
      supportsCompression: false,
      supportsTls: false,
      compressIn: false,
      compressOut: false,
      isUltrapeer: false,
      ultrapeerNeeded: false,
      isCrawler: false,
    },
    connectedAt: 0,
  };
}

function resolvePeerBrowseTarget(
  transfers: TransferService,
  peerKey: string,
): BrowseTarget | undefined {
  const peer = transfers.deps.connections.peers.get(peerKey);
  if (!peer) return undefined;
  const target = transfers.deps.connections.peerBrowseTarget(peer);
  const parsed = parsePeer(target || "");
  if (!parsed)
    throw new Error(`peer ${peerKey} has no browseable ip:port`);
  return { peer, host: parsed.host, port: parsed.port };
}

function resolveBrowseTarget(
  transfers: TransferService,
  target: string,
): BrowseTarget {
  const byPeer = resolvePeerBrowseTarget(transfers, target);
  if (byPeer) return byPeer;

  const parsed = parsePeer(target);
  if (!parsed) throw new Error(`no such peer ${target}`);
  if (transfers.deps.address.isSelfPeer(parsed.host, parsed.port)) {
    throw new Error("cannot browse self");
  }

  const existingPeer = [...transfers.deps.connections.peers.values()].find(
    (peer) => peerMatchesBrowseAddress(peer, parsed.host, parsed.port),
  );
  return {
    peer: existingPeer || syntheticBrowsePeer(parsed.host, parsed.port),
    host: parsed.host,
    port: parsed.port,
  };
}

function buildBrowseHostRequest(
  transfers: TransferService,
  host: string,
  port: number,
): string {
  return [
    "GET / HTTP/1.1",
    `Host: ${host}:${port}`,
    `User-Agent: ${transfers.config().userAgent}`,
    `Accept: ${BROWSE_HOST_ACCEPT}`,
    "Accept-Encoding: deflate",
    "Connection: close",
    "",
    "",
  ].join("\r\n");
}

function parseChunkSizeLine(
  body: Buffer,
  offset: number,
): {
  size: number;
  nextOffset: number;
} {
  const lineEnd = body.indexOf("\r\n", offset);
  if (lineEnd === -1) throw new Error("invalid chunked browse-host body");
  const rawSize = body
    .subarray(offset, lineEnd)
    .toString("latin1")
    .split(";", 1)[0]
    ?.trim();
  const size = Number.parseInt(rawSize || "", 16);
  if (!/^[0-9a-f]+$/i.test(rawSize) || !Number.isSafeInteger(size))
    throw new Error(
      `invalid browse-host chunk size ${JSON.stringify(rawSize)}`,
    );
  return { size, nextOffset: lineEnd + 2 };
}

function assertChunkTerminator(body: Buffer, offset: number): void {
  if (body.toString("latin1", offset, offset + 2) !== "\r\n") {
    throw new Error("invalid browse-host chunk terminator");
  }
}

function decodeChunkedBody(body: Buffer): Buffer {
  // Compact the private response buffer without retaining an object per chunk.
  let written = 0;
  let offset = 0;

  while (offset < body.length) {
    const parsed = parseChunkSizeLine(body, offset);
    const size = parsed.size;
    offset = parsed.nextOffset;
    if (size === 0) return body.subarray(0, written);
    if (offset + size + 2 > body.length)
      throw new Error("truncated browse-host chunk");
    body.copy(body, written, offset, offset + size);
    written += size;
    offset += size;
    assertChunkTerminator(body, offset);
    offset += 2;
  }

  throw new Error("truncated browse-host chunked stream");
}

function decodeBrowseHostBody(
  headers: Record<string, string>,
  body: Buffer,
): Buffer {
  const transferEncoding = headers["transfer-encoding"];
  let decoded = body;
  if (transferEncoding && !hasToken(transferEncoding, "chunked")) {
    throw new Error(
      `unsupported Transfer-Encoding ${JSON.stringify(transferEncoding)}`,
    );
  }
  if (hasToken(transferEncoding, "chunked")) {
    decoded = decodeChunkedBody(decoded);
  }

  const contentEncoding = headers["content-encoding"];
  if (!contentEncoding) return decoded;
  if (!hasToken(contentEncoding, "deflate")) {
    throw new Error(
      `unsupported Content-Encoding ${JSON.stringify(contentEncoding)}`,
    );
  }
  return zlib.inflateSync(decoded, {
    maxOutputLength: MAX_BROWSE_HOST_BODY_BYTES,
  });
}

function validateBrowseHostResponse(head: string): Record<string, string> {
  const first = head.replace(/\r\n/g, "\n").split("\n", 1)[0] || "";
  const status = Number(/^HTTP\/\d+\.\d+\s+(\d+)/i.exec(first)?.[1]);
  if (!Number.isFinite(status))
    throw new Error("invalid browse-host HTTP response");
  if (status === 406) {
    throw new Error("browse host rejected application/x-gnutella-packets");
  }
  if (status !== 200) {
    throw new Error(`browse host failed with ${first}`);
  }

  const headers = parseHttpHeaders(head);
  if (mediaTypeOf(headers["content-type"]) !== BROWSE_HOST_ACCEPT) {
    throw new Error(
      `unexpected browse-host content type ${JSON.stringify(headers["content-type"] || "")}`,
    );
  }
  return headers;
}

async function ingestBrowseHostBody(
  transfers: TransferService,
  target: BrowseTarget,
  body: Buffer,
  browseDescriptorId: Buffer,
): Promise<number> {
  const descriptorIdHex = browseDescriptorId.toString("hex");
  let added = 0;
  for (let offset = 0; offset < body.length;) {
    if (offset + HEADER_LEN > body.length) {
      throw new Error("truncated browse-host packet header");
    }
    const packetHeader = parseHeader(
      body.subarray(offset, offset + HEADER_LEN),
    );
    offset += HEADER_LEN;
    if (offset + packetHeader.payloadLength > body.length) {
      throw new Error("truncated browse-host packet payload");
    }
    if (packetHeader.payloadType !== TYPE.QUERY_HIT) {
      throw new Error(
        `unexpected browse-host packet type 0x${packetHeader.payloadType.toString(16)}`,
      );
    }
    const payload = body.subarray(
      offset,
      offset + packetHeader.payloadLength,
    );
    offset += packetHeader.payloadLength;
    added += await transfers.deps.router.ingestBrowse(
      target.peer,
      {
        descriptorId: browseDescriptorId,
        descriptorIdHex,
        payloadType: packetHeader.payloadType,
        ttl: packetHeader.ttl,
        hops: packetHeader.hops,
      },
      payload,
      target,
    );
  }

  return added;
}

/** Fetch a peer's shared-file listing and count ingested hits. */
export async function browsePeer(
  transfers: TransferService,
  targetSpec: string,
  descriptorId: Buffer,
): Promise<number> {
  const target = resolveBrowseTarget(transfers, targetSpec);
  if (transfers.config().blockedIps.includes(target.host))
    throw new Error("blocked browse address");
  const socket = transfers.createConnection({
    host: target.host,
    port: target.port,
  });
  socket.setNoDelay(true);
  socket.setTimeout(transfers.config().downloadTimeoutMs, () =>
    socket.destroy(new Error(BROWSE_HOST_TIMEOUT_MESSAGE)),
  );
  try {
    const { head, body } = await requestBrowseResponse(
      socket,
      buildBrowseHostRequest(transfers, target.host, target.port),
    );
    const headers = validateBrowseHostResponse(head);

    return ingestBrowseHostBody(
      transfers,
      target,
      decodeBrowseHostBody(headers, body),
      descriptorId,
    );
  } finally {
    if (socketCanEnd(socket)) socket.end();
    socket.destroy();
  }
}

function buildBrowseHostBody(transfers: TransferService): Buffer {
  const packets: Buffer[] = [];
  const shares = transfers.deps.shares.list();
  for (
    let offset = 0;
    offset < shares.length;
    offset += BROWSE_HOST_BATCH_SIZE
  ) {
    const batch = shares.slice(offset, offset + BROWSE_HOST_BATCH_SIZE);
    const payload = encodeQueryHit(
      transfers.deps.address.currentAdvertisedPort(),
      transfers.deps.address.currentAdvertisedHost(),
      transfers.config().advertisedSpeedKBps,
      batch,
      transfers.deps.serventId,
      {
        vendorCode: transfers.config().vendorCode,
        busy: false,
        haveUploaded: false,
        measuredSpeed: true,
        push: false,
        ggepHashes: !!transfers.config().enableGgep,
        browseHost: !!transfers.config().enableGgep,
      },
    );
    packets.push(
      buildHeader(
        BROWSE_HOST_DESCRIPTOR_ID,
        TYPE.QUERY_HIT,
        0,
        0,
        payload,
      ),
    );
  }
  return Buffer.concat(packets);
}

/** Recognize GET or HEAD requests for the browse endpoint. */
export function isBrowseHostGetRequest(head: string): boolean {
  const first = head.replace(/\r\n/g, "\n").split("\n", 1)[0] || "";
  return /^(GET|HEAD)\s+\/\s+HTTP\/(\d+\.\d+)$/i.test(first);
}

/** Serve local shares as a browse-host query-hit stream. */
export async function handleBrowseHostGet(
  transfers: TransferService,
  socket: net.Socket,
  head: string,
): Promise<boolean> {
  const request = transfers.parseExistingGetRequest(head);
  if (!acceptsBrowseHostQhits(request)) {
    socket.write(
      buildBrowseHostResponse("HTTP/1.1 406 Not Acceptable", [
        "Content-Length: 0",
      ]),
    );
    if (socketCanEnd(socket)) socket.end();
    return false;
  }

  socket.write(
    buildBrowseHostResponse(`${request.responseVersion} 200 OK`, [
      `Content-Type: ${BROWSE_HOST_ACCEPT}`,
    ]),
  );
  if (request.method !== "HEAD") {
    socket.write(buildBrowseHostBody(transfers));
  }
  if (socketCanEnd(socket)) socket.end();
  return false;
}
