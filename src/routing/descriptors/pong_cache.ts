import crypto from "node:crypto";
import type { PongCacheEntry } from "./types";

/** Hash a pong payload for cache deduplication. */
export function pongCacheKey(payload: Buffer): string {
  return crypto.createHash("sha1").update(payload).digest("hex");
}

type PongPriority = Pick<PongCacheEntry, "at" | "isNium">;

function preferredFirst(a: PongPriority, b: PongPriority): number {
  return Number(b.isNium) - Number(a.isNium) || b.at - a.at;
}

/** Evict ordinary pongs first, oldest within each group. */
export function overflowPongCacheKeys(
  entries: Iterable<[string, PongPriority]>,
  maxSize: number,
): string[] {
  const all = [...entries];
  if (all.length <= maxSize) return [];
  return all
    .sort((a, b) => preferredFirst(b[1], a[1]))
    .slice(0, all.length - maxSize)
    .map(([key]) => key);
}

/** Choose recent pongs within the remaining reply budget. */
export function selectCachedPongs(
  entries: Iterable<PongCacheEntry>,
  alreadySent: number,
  maxSent: number,
  exceptPeerKey: string,
  maxHops: number,
): PongCacheEntry[] {
  const available = Math.max(0, maxSent - alreadySent);
  if (available === 0) return [];
  return [...entries]
    .filter(
      (entry) =>
        entry.sourcePeerKey !== exceptPeerKey && entry.hops < maxHops,
    )
    .sort(preferredFirst)
    .slice(0, available);
}
