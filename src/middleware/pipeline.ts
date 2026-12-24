import { errMsg, ts } from "../shared";
import type { GnutellaEventListener } from "../types";
import { PendingDecisions, type Timer } from "./pending";
import type {
  LogFields,
  LogLevel,
  Middleware,
  MiddlewareControls,
  MiddlewareHook,
  MiddlewareInputs,
  MiddlewareOptions,
} from "./types";

type Entry<H extends MiddlewareHook> = {
  id: string;
  handle: Middleware<H>;
};
type PolicyHook = Exclude<MiddlewareHook, "download.complete">;
type Participation = { respond: boolean; relay: boolean };
type Decision = boolean | Promise<boolean>;
type Identity = {
  hook: MiddlewareHook;
  descriptorIdHex?: string;
  jobId?: string;
  middlewareId: string;
};

const dropTypes = {
  "query.incoming": "QUERY_DROPPED",
  "query.outgoing": "QUERY_DROPPED",
  "queryHit.incoming": "QUERY_HIT_DROPPED",
  "search.result": "SEARCH_RESULT_FILTERED",
  "queryHit.relayResult": "RELAY_RESULT_FILTERED",
} as const;

export function reportDrop(
  emit: GnutellaEventListener,
  id: Identity,
  reason: string,
): false {
  const event = { ...id, at: ts(), reason };
  if (id.hook === "share.index")
    emit({ ...event, type: "SHARE_FILTERED" });
  else if (id.hook === "download.complete")
    emit({ ...event, type: "DOWNLOAD_HELD", jobId: id.jobId! });
  else
    emit({
      ...event,
      type: dropTypes[id.hook],
      descriptorIdHex: id.descriptorIdHex!,
    });
  return false;
}

function reportFailure(
  emit: GnutellaEventListener,
  id: Identity,
  error: unknown,
): false {
  emit({
    ...id,
    type: "MIDDLEWARE_ERROR",
    at: ts(),
    message: errMsg(error),
  });
  return reportDrop(emit, id, "Middleware failed");
}

function logger(emit: GnutellaEventListener, id: Identity) {
  const log = (level: LogLevel) => (message: string, fields?: LogFields) =>
    emit({
      ...id,
      type: "MIDDLEWARE_LOG",
      at: ts(),
      level,
      message,
      fields,
    });
  return {
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
  };
}

/** A decision belongs to one handler. No routing occurs inside next(). */
export class Step {
  private continued = false;
  private reason?: string;

  constructor(
    private readonly emit: GnutellaEventListener,
    readonly id: Identity,
  ) {}

  invoke<H extends MiddlewareHook>(
    handle: Middleware<H>,
    input: MiddlewareInputs[H],
    controls: MiddlewareControls[H],
  ): void | Promise<void> {
    const context = Object.assign(structuredClone(input), controls, {
      log: logger(this.emit, this.id),
      drop: (reason = "Dropped by middleware") => {
        this.reason ??= reason;
      },
    });
    const result = handle(context, () => {
      if (this.continued) throw new Error("next() called twice");
      this.continued = true;
    });
    if (result && typeof result.then === "function")
      return Promise.resolve(result);
  }

  get rejection(): string | undefined {
    if (this.reason !== undefined) return this.reason;
    if (!this.continued) return "Middleware did not continue";
    return undefined;
  }
}

export class Pipeline {
  private readonly chains: { [H in MiddlewareHook]: Entry<H>[] } = {
    "query.incoming": [],
    "query.outgoing": [],
    "queryHit.incoming": [],
    "search.result": [],
    "queryHit.relayResult": [],
    "share.index": [],
    "download.complete": [],
  };

  readonly pending: PendingDecisions;

  constructor(
    private readonly emit: GnutellaEventListener,
    timer: Timer = { setTimeout, clearTimeout },
    options?: MiddlewareOptions,
    incoming?: MiddlewareOptions,
  ) {
    this.pending = new PendingDecisions(timer, options, incoming);
  }

  use<H extends MiddlewareHook>(
    hook: H,
    handle: Middleware<H>,
    id?: string,
  ): () => void {
    if (!Object.hasOwn(this.chains, hook))
      throw new TypeError(`Unknown middleware hook: ${hook}`);
    if (typeof handle !== "function")
      throw new TypeError(`Expected a function for ${hook}`);
    const chain: Entry<H>[] = this.chains[hook];
    const entry = { id: id || handle.name || "anonymous", handle };
    chain.push(entry);
    return () => {
      const index = chain.indexOf(entry);
      if (index >= 0) chain.splice(index, 1);
    };
  }

  completion() {
    return this.chains["download.complete"].slice();
  }

  has(hook: MiddlewareHook): boolean {
    return this.chains[hook].length > 0;
  }

  reviewsHits() {
    return (
      this.has("queryHit.incoming") ||
      this.has("queryHit.relayResult") ||
      this.has("search.result")
    );
  }

  async incoming(
    input: MiddlewareInputs["query.incoming"],
    accept: (value: Participation) => void,
  ) {
    const participation = { respond: true, relay: true };
    const decision = this.run("query.incoming", input, participation);
    if (decision instanceof Promise ? await decision : decision)
      accept(participation);
  }

  allow<H extends Exclude<PolicyHook, "query.incoming">>(
    hook: H,
    input: MiddlewareInputs[H],
  ): Decision {
    return this.run(hook, input);
  }

  /** Keep synchronous paths immediate. Only suspend the operation that returned a promise. */
  private run<H extends PolicyHook>(
    hook: H,
    input: MiddlewareInputs[H],
    participation?: Participation,
  ): Decision {
    const handlers: Entry<H>[] = this.chains[hook];
    if (!handlers.length) return true;
    const chain = handlers.slice();
    const descriptorIdHex =
      "descriptorIdHex" in input ? input.descriptorIdHex : undefined;
    const peerKey = "peer" in input ? input.peer.key : undefined;
    const id = { hook, descriptorIdHex, middlewareId: "gnutonium" };
    const pending = this.pending.begin(
      { hook, descriptorIdHex, peerKey },
      (reason) => reportDrop(this.emit, id, reason),
    );
    if (!pending) return false;
    const { signal, cancelled, finish } = pending;
    const fail = (error: unknown) =>
      finish() && reportFailure(this.emit, id, error);
    let index = 0;
    const advance = (): Decision => {
      while (index < chain.length) {
        const entry = chain[index++]!;
        id.middlewareId = entry.id;
        const step = new Step(this.emit, { ...id });
        const current = participation && { ...participation };
        const approved = () => {
          if (signal.aborted) return false;
          if (step.rejection !== undefined) {
            finish();
            return reportDrop(this.emit, id, step.rejection);
          }
          if (participation) Object.assign(participation, current);
          return true;
        };
        try {
          const result = step.invoke<H>(
            entry.handle,
            input,
            controls(signal, current) as MiddlewareControls[H],
          );
          if (result)
            return Promise.race([result, cancelled]).then(
              () => approved() && advance(),
              fail,
            );
          if (!approved()) return false;
        } catch (error) {
          return fail(error);
        }
      }
      return finish();
    };
    return advance();
  }
}

// Retained controls may only affect their own handler's decision.
function controls(signal: AbortSignal, current?: Participation) {
  if (!current) return { signal };
  return {
    signal,
    preventRelay: () => {
      current.relay = false;
    },
    preventResponse: () => {
      current.respond = false;
    },
  };
}
