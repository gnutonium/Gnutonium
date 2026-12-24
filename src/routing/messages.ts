import { descriptorTypeName } from "../connections/transport";
import type { PeerConnection as Peer } from "../connections/types";
import { TYPE } from "../const";
import type { Pipeline } from "../middleware/pipeline";
import { ts } from "../shared";
import type { QueryDescriptor, Route } from "../types";
import {
  decodeQueryHit,
  encodeBye,
  encodeQueryHit,
  parseBye,
  parsePush,
  parseQuery,
  selectQueryHitRecords,
} from "../wire/codec";
import { firstSha1Urn } from "../wire/content_urn";
import type { DescriptorHeader } from "../wire/types";
import {
  forwardedDescriptorLifetime,
  normalizeQueryLifetime as normalizeQueryLifetimePolicy,
  queryHitReplyTtl,
  responseRouteDecision,
  shouldMarkDescriptorSeen,
  shouldSuppressDescriptor,
} from "./descriptors";
import type {
  DescriptorLifetime,
  ResponseRouteDecision,
} from "./descriptors/types";
import { splitSearchTerms } from "./qrp";
import { routeQueryToPeers } from "./queries";
import type { MessageRouter } from "./router";

type RoutedDescriptor = Pick<
  DescriptorHeader,
  "descriptorId" | "descriptorIdHex" | "payloadType" | "ttl" | "hops"
>;

/** Apply routing guards before dispatching a descriptor. */
export function handleDescriptor(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): void {
  if (router.rejectRelayedLeafDescriptor(peer, hdr)) return;
  if (router.shouldIgnoreDescriptor(peer, hdr, payload)) return;
  if (shouldMarkDescriptorSeen(hdr.payloadType)) {
    router.markSeen(hdr.payloadType, hdr.descriptorIdHex, payload);
  }
  router.dispatchDescriptor(peer, hdr, payload);
}

/** Invoke the handler for a descriptor's payload type. */
export function dispatchDescriptor(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): void {
  switch (hdr.payloadType) {
    case TYPE.PING:
      router.onPingDescriptor(peer, hdr, payload);
      return;
    case TYPE.PONG:
      router.onPong(peer, hdr, payload);
      return;
    case TYPE.BYE:
      router.onBye(peer, payload);
      return;
    case TYPE.ROUTE_TABLE_UPDATE:
      router.onRouteTableUpdate(peer, payload);
      return;
    case TYPE.QUERY:
      router.onQueryDescriptor(peer, hdr, payload);
      return;
    case TYPE.QUERY_HIT:
      router.onQueryHit(peer, hdr, payload);
      return;
    case TYPE.PUSH:
      void router.onPush(peer, hdr, payload);
      return;
    default:
      return;
  }
}

/** Answer a query locally and relay it when allowed. */
export function onQueryDescriptor(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): void {
  const q = parseQuery(payload);
  const normalized = router.normalizeQueryLifetime(hdr.ttl, hdr.hops);
  const peerInfo = router.deps.transport.peerInfo(peer);
  router.deps.emit({
    type: "QUERY_RECEIVED",
    at: ts(),
    peer: peerInfo,
    descriptorIdHex: hdr.descriptorIdHex,
    ttl: normalized?.ttl ?? hdr.ttl,
    hops: hdr.hops,
    search: q.search,
    urns: q.urns,
  });
  if (!normalized) return;
  hdr.ttl = normalized.ttl;
  hdr.hops = normalized.hops;
  if (router.shouldIgnoreQuery(hdr, q)) return;
  const { pipeline, transport } = router.deps;
  if (!pipeline?.has("query.incoming")) {
    participate(router, peer, hdr, payload, q, true, true);
    return;
  }
  const { rawExtensions, ...query } = q;
  const input = {
    descriptorIdHex: hdr.descriptorIdHex,
    query,
    peer: peerInfo,
    ttl: hdr.ttl,
    hops: hdr.hops,
  };
  // Do not pin the socket's entire receive buffer across an async decision.
  const frame = Buffer.from(payload);
  const header = { ...hdr, descriptorId: Buffer.from(hdr.descriptorId) };
  void pipeline
    .incoming(input, ({ respond, relay }) => {
      if (peer.closingAfterBye || transport.peers.get(peer.key) !== peer)
        return;
      participate(
        router,
        peer,
        header,
        frame,
        parseQuery(frame),
        respond,
        relay,
      );
    })
    .catch((error: unknown) => delayedError(peer, error));
}

// Delayed writes are outside the socket reader's synchronous error handler.
function delayedError(peer: Peer, error: unknown) {
  peer.socket.destroy(
    error instanceof Error ? error : new Error(String(error)),
  );
}

function participate(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
  q: QueryDescriptor,
  respond: boolean,
  relay: boolean,
): void {
  if (relay)
    router.queryRoutes.set(hdr.descriptorIdHex, {
      peerKey: peer.key,
      ts: router.now(),
    });
  if (respond) router.respondQueryHit(peer, hdr, q);
  if (!relay || !router.deps.transport.shouldRelayQueries()) return;
  routeQueryToPeers(
    router,
    hdr.descriptorId,
    hdr.ttl,
    hdr.hops,
    payload,
    q,
    peer.key,
  );
}

type HitRoute = Exclude<ResponseRouteDecision, { kind: "drop" }>;

/** Parse synchronously so malformed frames still reach the socket reader's guards. */
export function onQueryHit(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): void {
  const decision = responseRouteDecision(
    router.queryRoutes.get(hdr.descriptorIdHex),
    { nodeMode: router.deps.transport.nodeMode() },
  );
  if (decision.kind === "drop") return;
  const pipeline = router.deps.pipeline;
  const relay =
    decision.kind === "forward" && pipeline?.has("queryHit.relayResult")
      ? { pipeline, boundaries: new Array<number>() }
      : undefined;
  if (pipeline?.reviewsHits()) {
    payload = Buffer.from(payload);
    hdr = { ...hdr, descriptorId: Buffer.from(hdr.descriptorId) };
  }
  const qh = decodeQueryHit(payload, relay?.boundaries);
  const hit = { router, peer, hdr, payload, decision, qh };
  void deliverHit(hit, relay).catch((error: unknown) =>
    delayedError(peer, error),
  );
}

type Hit = {
  router: MessageRouter;
  peer: Peer;
  hdr: RoutedDescriptor;
  payload: Buffer;
  decision: HitRoute;
  qh: ReturnType<typeof decodeQueryHit>;
};

function currentRoute({ router, peer, hdr, decision }: Hit) {
  const id = hdr.descriptorIdHex;
  const { transport } = router.deps;
  if (peer.closingAfterBye || transport.peers.get(peer.key) !== peer)
    return false;
  const route = responseRouteDecision(router.queryRoutes.get(id), {
    nodeMode: transport.nodeMode(),
  });
  if (decision.kind === "local") return route.kind === "local";
  return route.kind === "forward" && route.route === decision.route;
}

/** Apply packet policy first, then any per-file forwarding restrictions. */
async function deliverHit(
  hit: Hit,
  relay?: { pipeline: Pipeline; boundaries: number[] },
) {
  const { router, peer, hdr, qh, decision } = hit;
  const allowed = router.allowHit(peer, hdr, qh, decision.kind);
  if (allowed instanceof Promise) {
    if (!(await allowed) || !currentRoute(hit)) return;
  } else if (!allowed) return;
  if (!relay) return routeHit(hit);
  return filterRelay(hit, relay.pipeline, relay.boundaries);
}

async function filterRelay(
  hit: Hit,
  pipeline: Pipeline,
  boundaries: number[],
) {
  const { router, peer, hdr, qh } = hit;
  const info = router.deps.transport.peerInfo(peer);
  const keep: boolean[] = [];
  for (const { rawExtension, ...record } of qh.results) {
    const accepted = pipeline.allow("queryHit.relayResult", {
      descriptorIdHex: hdr.descriptorIdHex,
      peer: info,
      serventIdHex: qh.serventIdHex,
      hit: { ...record, sha1Urn: firstSha1Urn(record.urns) },
    });
    if (accepted instanceof Promise) {
      keep.push(await accepted);
      if (!currentRoute(hit)) return;
    } else keep.push(accepted);
  }
  const payload = selectQueryHitRecords(hit.payload, boundaries, keep);
  if (payload) return routeHit({ ...hit, payload });
}

function routeHit({ router, peer, hdr, payload, decision, qh }: Hit) {
  router.pushRoutes.set(qh.serventIdHex, {
    peerKey: peer.key,
    ts: router.now(),
  });
  if (decision.kind === "local") {
    return router.deps.search.ingest(
      {
        queryIdHex: hdr.descriptorIdHex,
        queryHops: hdr.hops,
        viaPeerKey: peer.key,
      },
      qh,
      peer.socket.remoteAddress,
    );
  }
  router.forwardToRoute(
    decision.route,
    TYPE.QUERY_HIT,
    hdr.descriptorId,
    hdr.ttl,
    hdr.hops,
    payload,
  );
}

/** Fulfill a local push request or forward it toward its owner. */
export async function onPush(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): Promise<void> {
  const push = parsePush(payload);
  if (push.serventIdHex === router.deps.serventId.toString("hex")) {
    await router.deps.fulfillPush(push, peer.socket.remoteAddress);
    return;
  }
  if (router.deps.transport.nodeMode() === "leaf") return;
  const decision = responseRouteDecision(
    router.pushRoutes.get(push.serventIdHex),
    { nodeMode: router.deps.transport.nodeMode() },
  );
  if (decision.kind !== "forward") return;
  router.forwardToRoute(
    decision.route,
    TYPE.PUSH,
    hdr.descriptorId,
    hdr.ttl,
    hdr.hops,
    payload,
  );
}

/** Consume a disconnect notice and end the peer socket. */
export function onBye(
  _router: MessageRouter,
  peer: Peer,
  payload: Buffer,
): void {
  try {
    parseBye(payload);
  } catch {}
  peer.socket.end();
}

/** Forward along a saved route with updated TTL and hops. */
export function forwardToRoute(
  router: MessageRouter,
  route: Route,
  payloadType: number,
  descriptorId: Buffer,
  ttl: number,
  hops: number,
  payload: Buffer,
): void {
  const lifetime = forwardedDescriptorLifetime(ttl, hops);
  if (!lifetime) return;
  const peer = router.deps.transport.peers.get(route.peerKey);
  if (!peer) return;
  router.deps.transport.sendToPeer(
    peer,
    payloadType,
    descriptorId,
    lifetime.ttl,
    lifetime.hops,
    payload,
  );
}

/** Send a descriptor to every peer except an optional exclusion. */
export function broadcast(
  router: MessageRouter,
  payloadType: number,
  descriptorId: Buffer,
  ttl: number,
  hops: number,
  payload: Buffer,
  exceptPeerKey?: string,
): void {
  for (const peer of router.deps.transport.peers.values()) {
    if (exceptPeerKey && peer.key === exceptPeerKey) continue;
    router.deps.transport.sendToPeer(
      peer,
      payloadType,
      descriptorId,
      ttl,
      hops,
      payload,
    );
  }
}

/** Route an originating query using its encoded payload. */
export function broadcastQuery(
  router: MessageRouter,
  descriptorId: Buffer,
  ttl: number,
  hops: number,
  payload: Buffer,
  _search: string,
  exceptPeerKey?: string,
): void {
  routeQueryToPeers(
    router,
    descriptorId,
    ttl,
    hops,
    payload,
    parseQuery(payload),
    exceptPeerKey,
    true,
  );
}

/** Clamp query lifetime or reject invalid TTL and hops. */
export function normalizeQueryLifetime(
  router: MessageRouter,
  ttl: number,
  hops: number,
): DescriptorLifetime | null {
  return normalizeQueryLifetimePolicy(ttl, hops, router.config().maxTtl);
}

/** Recognize a one-hop request for the full share index. */
export function isIndexQuery(
  _router: MessageRouter,
  hdr: Pick<DescriptorHeader, "ttl" | "hops">,
  q: QueryDescriptor,
): boolean {
  return hdr.ttl === 1 && hdr.hops === 0 && q.search === "    ";
}

/** Reject empty or trivial searches except valid index queries. */
export function shouldIgnoreQuery(
  router: MessageRouter,
  hdr: Pick<DescriptorHeader, "ttl" | "hops">,
  q: QueryDescriptor,
): boolean {
  if (q.urns.length) return false;
  if (router.isIndexQuery(hdr, q)) return false;
  if (!q.search.trim()) return true;
  const words = splitSearchTerms(q.search);
  if (!words.length) return true;
  return words.every((word) => word.length <= 1);
}

/** Check duplicate and closing-peer suppression rules. */
export function shouldIgnoreDescriptor(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
  payload: Buffer,
): boolean {
  return shouldSuppressDescriptor({
    closingAfterBye: !!peer.closingAfterBye,
    payloadType: hdr.payloadType,
    alreadySeen: router.hasSeen(
      hdr.payloadType,
      hdr.descriptorIdHex,
      payload,
    ),
  });
}

/** Disconnect a leaf that relays another node's traffic. */
export function rejectRelayedLeafDescriptor(
  router: MessageRouter,
  peer: Peer,
  hdr: RoutedDescriptor,
): boolean {
  if (!router.deps.transport.isLeafPeer(peer) || hdr.hops === 0)
    return false;
  if (peer.capabilities.supportsBye)
    router.sendBye(
      peer,
      414,
      `Leaf node relayed ${descriptorTypeName(hdr.payloadType)}`,
    );
  else peer.socket.end();
  return true;
}

/** Send a disconnect notice and mark the peer as closing. */
export function sendBye(
  router: MessageRouter,
  peer: Peer,
  code: number,
  message: string,
): void {
  peer.closingAfterBye = true;
  router.deps.transport.sendToPeer(
    peer,
    TYPE.BYE,
    router.randomId16(),
    1,
    0,
    encodeBye(code, message),
  );
}

/** Send bounded batches of matching local shares. */
export function respondQueryHit(
  router: MessageRouter,
  peer: Peer,
  hdr: Pick<DescriptorHeader, "descriptorId" | "hops" | "ttl">,
  payloadOrQuery: Buffer | QueryDescriptor,
): void {
  const q = Buffer.isBuffer(payloadOrQuery)
    ? parseQuery(payloadOrQuery)
    : payloadOrQuery;
  const matches = router.isIndexQuery(hdr, q)
    ? router.deps.shares.list()
    : router.deps.shares.matches(q);
  if (!matches.length) return;
  const limit = Math.max(1, router.config().maxResultsPerQuery);
  const batchSize = 16;
  const chosen = matches.slice(0, limit);
  const replyTtl = queryHitReplyTtl(hdr.hops, router.config().maxTtl);
  for (let off = 0; off < chosen.length; off += batchSize) {
    const batch = chosen.slice(off, off + batchSize);
    const out = encodeQueryHit(
      router.deps.address.currentAdvertisedPort(),
      router.deps.address.currentAdvertisedHost(),
      router.config().advertisedSpeedKBps,
      batch,
      router.deps.serventId,
      {
        vendorCode: router.config().vendorCode,
        push: false,
        busy: false,
        haveUploaded: false,
        measuredSpeed: true,
        ggepHashes: q.ggepHAllowed && !!router.config().enableGgep,
        browseHost: !!router.config().enableGgep,
      },
    );
    router.deps.transport.sendToPeer(
      peer,
      TYPE.QUERY_HIT,
      hdr.descriptorId,
      replyTtl,
      0,
      out,
    );
  }
}
