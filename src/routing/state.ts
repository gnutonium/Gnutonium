import { LOCAL_ROUTE } from "../const";
import type { Route } from "../types";
import { seenKey } from "./descriptors/seen";
import type { MessageRouter } from "./router";

/** Bound peer-controlled state even when arrivals outpace TTL cleanup. */
export class RoutingCache<T> extends Map<string, T> {
  constructor(
    private readonly limit: number,
    private readonly keepLocal = false,
  ) {
    super();
  }

  override set(key: string, value: T): this {
    if (this.keepLocal && this.get(key) === LOCAL_ROUTE) return this;
    // Refresh insertion order and evict in batches to avoid repeatedly
    // walking past active local searches when the table is full.
    this.delete(key);
    if (this.size >= this.limit) this.evictOldest();
    if (this.size >= this.limit && value !== LOCAL_ROUTE) return this;
    return super.set(key, value);
  }

  private evictOldest(): void {
    let remaining = Math.ceil(this.limit / 8);
    for (const [oldest, entry] of this) {
      if (this.keepLocal && entry === LOCAL_ROUTE) continue;
      this.delete(oldest);
      if (--remaining === 0) break;
    }
  }
}

/** Record a descriptor's deduplication key and arrival time. */
export function markSeen(
  router: MessageRouter,
  payloadType: number,
  descriptorIdHex: string,
  payload?: Buffer,
): void {
  router.seen.set(
    seenKey(payloadType, descriptorIdHex, payload),
    router.now(),
  );
}

/** Check whether a descriptor's deduplication key is known. */
export function hasSeen(
  router: MessageRouter,
  payloadType: number,
  descriptorIdHex: string,
  payload?: Buffer,
): boolean {
  return router.seen.has(seenKey(payloadType, descriptorIdHex, payload));
}

/** Remove expired descriptor deduplication entries. */
export function pruneSeenEntries(
  router: MessageRouter,
  now: number,
  maxAgeMs: number,
): void {
  for (const [key, at] of router.seen) {
    if (now - at > maxAgeMs) router.seen.delete(key);
  }
}

/** Remove expired forwarding routes, preserving local routes. */
export function pruneRouteEntries(
  _router: MessageRouter,
  routes: Map<string, Route | typeof LOCAL_ROUTE>,
  now: number,
  maxAgeMs: number,
): void {
  for (const [key, route] of routes) {
    if (route !== LOCAL_ROUTE && now - route.ts > maxAgeMs)
      routes.delete(key);
  }
}

/** Remove expired servent-to-peer push routes. */
export function prunePushRoutes(
  router: MessageRouter,
  now: number,
  maxAgeMs: number,
): void {
  for (const [key, route] of router.pushRoutes) {
    if (now - route.ts > maxAgeMs) router.pushRoutes.delete(key);
  }
}

/** Remove expired cached pong payloads. */
export function prunePongCache(
  router: MessageRouter,
  now: number,
  maxAgeMs: number,
): void {
  for (const [key, entry] of router.pongCache) {
    if (now - entry.at > maxAgeMs) router.pongCache.delete(key);
  }
}
