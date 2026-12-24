import {
  isAllowedPeerReferral,
  isRoutableIpv4,
} from "../discovery/addresses";
import { ts } from "../shared";
import type { GnutellaEventListener, SearchHit } from "../types";
import { parseQueryHit } from "../wire/codec";
import { firstSha1Urn } from "../wire/content_urn";

type ResultOrigin = {
  queryIdHex: string;
  queryHops: number;
  viaPeerKey: string;
};

const MAX_RESULTS = 1000;
const MAX_RESULT_TEXT_BYTES = 8 * 1024 * 1024;

type Candidate = Omit<SearchHit, "resultNo">;

// Include a per-string allowance so many tiny fields also consume the budget.
function resultCost(hit: Candidate): number {
  let bytes = 2 * hit.fileName.length;
  for (const fields of [hit.urns, hit.metadata])
    for (const field of fields ?? []) bytes += 32 + 2 * field.length;
  return bytes;
}

function resultCandidate(
  origin: ResultOrigin,
  packet: ReturnType<typeof parseQueryHit>,
  result: ReturnType<typeof parseQueryHit>["results"][number],
  reporterHost?: string,
) {
  const candidate: Candidate = {
    ...origin,
    remoteHost: packet.ip,
    remotePort: packet.port,
    speedKBps: packet.speedKBps,
    fileIndex: result.fileIndex,
    fileName: result.fileName,
    fileSize: result.fileSize,
    serventIdHex: packet.serventIdHex,
    sha1Urn: firstSha1Urn(result.urns),
    urns: [...result.urns],
    metadata: [...result.metadata],
    vendorCode: packet.vendorCode,
    needsPush: packet.flagPush,
    busy: packet.flagBusy,
  };
  if (!isRoutableIpv4(packet.ip)) {
    if (isAllowedPeerReferral(packet.ip, reporterHost))
      candidate.localReferral = true;
    else candidate.needsPush = true;
  }
  return candidate;
}

/** Stores numbered search results and emits result events. */
export class SearchResults {
  private readonly results: SearchHit[] = [];
  private retainedBytes = 0;

  /** Attach the result event listener. */
  constructor(
    private readonly emit: GnutellaEventListener,
    private readonly allocateResultNo: () => number,
    private readonly accept?: (
      hit: Candidate,
    ) => boolean | Promise<boolean>,
    private readonly active: () => boolean = () => true,
  ) {}

  /** Number incoming hits, retain them, and emit events. */
  async ingest(
    origin: ResultOrigin,
    packet: ReturnType<typeof parseQueryHit>,
    reporterHost?: string,
  ): Promise<void> {
    for (const result of packet.results) {
      if (!this.active()) break;
      const candidate = resultCandidate(
        origin,
        packet,
        result,
        reporterHost,
      );
      const bytes = resultCost(candidate);
      if (bytes > MAX_RESULT_TEXT_BYTES) continue;
      const accepted = this.accept?.(candidate) ?? true;
      if (!(accepted instanceof Promise ? await accepted : accepted))
        continue;
      if (!this.active()) break;
      this.retain(candidate, bytes);
    }
  }

  private retain(candidate: Candidate, bytes: number) {
    const hit = { ...candidate, resultNo: this.allocateResultNo() };
    this.results.push(hit);
    this.retainedBytes += bytes;
    if (
      this.results.length > 1024 ||
      this.retainedBytes > MAX_RESULT_TEXT_BYTES
    )
      this.prune();
    this.emit({
      type: "QUERY_RESULT",
      at: ts(),
      hit: structuredClone(hit),
    });
  }

  /** Count retained results without copying them. */
  get count(): number {
    return this.results.length;
  }

  /** Return detached copies of search results. */
  snapshot(): SearchHit[] {
    return structuredClone(this.results);
  }

  /** Find a numbered result in this session. */
  resolve(resultNo: number): SearchHit | undefined {
    const hit = this.results.find(
      (candidate) => candidate.resultNo === resultNo,
    );
    return hit && structuredClone(hit);
  }

  /** Keep only the newest thousand search results. */
  prune(): void {
    while (
      this.results.length > MAX_RESULTS ||
      this.retainedBytes > MAX_RESULT_TEXT_BYTES
    )
      this.retainedBytes -= resultCost(this.results.shift()!);
  }
}
