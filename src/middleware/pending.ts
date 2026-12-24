import type { GnutellaServentCollaborators } from "../types";
import type { MiddlewareHook, MiddlewareOptions } from "./types";

export type Timer = Pick<
  GnutellaServentCollaborators["scheduler"],
  "setTimeout" | "clearTimeout"
>;
type Scope = {
  hook: MiddlewareHook;
  peerKey?: string;
  descriptorIdHex?: string;
};
type Pending = Scope & { cancel: (reason: string) => void };

function limit(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647)
    throw new RangeError("Invalid middleware " + name);
  return value;
}

function limits(options: MiddlewareOptions) {
  return {
    maxPending: limit(options.maxPending ?? 32, "maxPending"),
    timeoutMs: limit(options.timeoutMs ?? 5000, "timeoutMs"),
  };
}

/** Bound each hook independently so slow policies cannot starve other hooks. */
export class PendingDecisions {
  private readonly tasks = new Map<MiddlewareHook, Set<Pending>>();
  private readonly defaults;
  private readonly incoming;
  private stopped = false;

  constructor(
    private readonly timer: Timer,
    options: MiddlewareOptions = {},
    incoming: MiddlewareOptions = {},
  ) {
    this.defaults = limits(options);
    this.incoming = limits({ ...options, ...incoming });
  }

  private cancel(matches: (task: Pending) => boolean, reason: string) {
    for (const tasks of this.tasks.values())
      for (const task of [...tasks])
        if (matches(task)) task.cancel(reason);
  }

  cancelPeer(peerKey: string) {
    this.cancel((task) => task.peerKey === peerKey, "Peer disconnected");
  }

  cancelSearch(id: string) {
    this.cancel((task) => task.descriptorIdHex === id, "Search cleared");
  }

  stop() {
    this.stopped = true;
    this.cancel(() => true, "Node stopped");
  }

  begin(scope: Scope, drop: (reason: string) => void) {
    if (this.stopped) return;
    const incoming = scope.hook === "query.incoming";
    const { maxPending, timeoutMs } = incoming
      ? this.incoming
      : this.defaults;
    const tasks = this.tasks.get(scope.hook) ?? new Set<Pending>();
    this.tasks.set(scope.hook, tasks);
    if (tasks.size >= maxPending) {
      drop(
        incoming
          ? "Too many pending queries"
          : "Too many pending decisions",
      );
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const cancelled = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    const task = {
      ...scope,
      cancel: (reason: string) => {
        if (!finish()) return;
        controller.abort(reason);
        drop(reason);
      },
    };
    tasks.add(task);
    const timer = this.timer.setTimeout(
      () =>
        task.cancel(
          incoming ? "Query moderation timed out" : "Middleware timed out",
        ),
      timeoutMs,
    );
    const finish = () => {
      if (!tasks.delete(task)) return false;
      this.timer.clearTimeout(timer);
      return true;
    };
    return { signal, cancelled, finish };
  }
}
