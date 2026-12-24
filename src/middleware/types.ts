import type {
  PeerInfo,
  QueryDescriptor,
  QueryHitDescriptor,
  SearchHit,
  ShareFile,
} from "../types";

type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
type Query = Omit<QueryDescriptor, "rawExtensions">;
type Packet = Omit<
  QueryHitDescriptor,
  "serventId" | "qhdPrivateArea" | "results"
> & {
  results: Omit<QueryHitDescriptor["results"][number], "rawExtension">[];
};
type Incoming = {
  descriptorIdHex: string;
  peer: PeerInfo;
  ttl: number;
  hops: number;
  query: Query;
};
export type MiddlewareInputs = {
  /** Once per valid incoming query, before local matching and routing. */
  "query.incoming": Incoming;
  /** Once per locally initiated search, excluding relayed queries. */
  "query.outgoing": { descriptorIdHex: string; query: Query; ttl: number };
  /** Once per routable packet, before push routing or result storage. */
  "queryHit.incoming": {
    descriptorIdHex: string;
    peer: PeerInfo;
    ttl: number;
    hops: number;
    destination: "local" | "forward" | "browse";
    packet: Packet;
  };
  /** One file in a QUERY HIT being relayed to another peer. */
  "queryHit.relayResult": {
    descriptorIdHex: string;
    peer: PeerInfo;
    serventIdHex: string;
    hit: Packet["results"][number] & { sha1Urn?: string };
  };
  /** One file before share catalog, ZIP metadata and QRP indexing. */
  "share.index": {
    file: Pick<ShareFile, "name" | "rel" | "size" | "mtimeMs">;
  };
  /** Inspect a staged file after verification and before release. */
  "download.complete": {
    descriptorIdHex: string;
    jobId: string;
    fileName: string;
    fileSize: number;
    sha1Urn?: string;
    incompletePath: string;
    destPath: string;
    mode: "direct" | "push";
  };
  /** One local search or browse result before numbering and retention. */
  "search.result": {
    descriptorIdHex: string;
    hit: Omit<SearchHit, "resultNo">;
    kind: "query" | "browse";
  };
};
export type MiddlewareHook = keyof MiddlewareInputs;
export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, string | number | boolean | null>;
type Log = (message: string, fields?: LogFields) => void;

type Controls = {
  "query.incoming": {
    /** Skip local answers. Call next() to continue. */
    preventResponse(): void;
    /** Skip forwarding to every peer. Call next() to continue. */
    preventRelay(): void;
  };
  "query.outgoing": {};
  "queryHit.incoming": {};
  "queryHit.relayResult": {};
  "share.index": {};
  "download.complete": {};
  "search.result": {};
};

export type MiddlewareControls = {
  [H in MiddlewareHook]: Controls[H] & { readonly signal: AbortSignal };
};

export type MiddlewareContext<H extends MiddlewareHook> = Snapshot<
  MiddlewareInputs[H]
> &
  MiddlewareControls[H] & {
    readonly log: Record<LogLevel, Log>;
    /** Stop this operation and skip all remaining handlers. */
    drop(reason?: string): void;
  };

export type Middleware<H extends MiddlewareHook> = (
  ctx: MiddlewareContext<H>,
  next: () => void,
) => void | Promise<void>;

export type MiddlewareOptions = {
  /** Deadline for the entire chain in milliseconds. Defaults to 5000. */
  timeoutMs?: number;
  /** Maximum concurrent decisions per hook per node. Defaults to 32. */
  maxPending?: number;
};

export type QueryModerationOptions = MiddlewareOptions;

type Decision = {
  at: string;
  descriptorIdHex?: string;
  jobId?: string;
  middlewareId: string;
  hook: MiddlewareHook;
};
type QueryDecision = Decision & { descriptorIdHex: string };
export type MiddlewareEvent =
  | (Decision & { type: "SHARE_FILTERED"; reason: string })
  | (Decision & { type: "DOWNLOAD_HELD"; jobId: string; reason: string })
  | (QueryDecision & { type: "RELAY_RESULT_FILTERED"; reason: string })
  | (QueryDecision & { type: "QUERY_DROPPED"; reason: string })
  | (QueryDecision & { type: "QUERY_HIT_DROPPED"; reason: string })
  | (QueryDecision & { type: "SEARCH_RESULT_FILTERED"; reason: string })
  | (Decision & { type: "MIDDLEWARE_ERROR"; message: string })
  | (Decision & {
      type: "MIDDLEWARE_LOG";
      level: LogLevel;
      message: string;
      fields?: LogFields;
    });
