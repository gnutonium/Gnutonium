# Prefer Gnutonium peers

Make NIUM preference automatic at three existing selection points. Keep the current eligibility checks and limits. Put eligible NIUM entries first, preserving the existing order within each group. Other clients fill the remaining slots.

## Implementation

1. **Bootstrap dials** — In [bootstrap.ts](src/discovery/gwebcache/bootstrap.ts), set `getVendors: true` on the existing lookup. In `mergeBootstrapResponse`, order the parsed `hostEntries` by whether their vendor matches `DEFAULT_VENDOR_CODE` before applying `maxPeers`. Pass the usual endpoint strings to the dialer. Vendorless responses retain their order.
2. **Handshake referrals** — In [selectTryPeers](src/connections/handshake.ts), visit connected peers whose `capabilities.userAgent` starts with the `Gnutonium/` product token first, then the other connected peers. Keep the existing endpoint checks, limit and remembered-peer fallback.
3. **Cached pongs** — In [pings.ts](src/routing/pings.ts), use the [GGEP codec](src/wire/ggep.ts) to advertise our configured vendor in `VC` on self-pongs. Read `VC` once from each incoming pong. The vendor describes the advertised endpoint, which may differ from the sender. Missing or malformed data gets ordinary priority. Store one `isNium` boolean on the existing cache entry. In [pong_cache.ts](src/routing/descriptors/pong_cache.ts), serve NIUM first and evict ordinary entries first, using the current recency order within each group.

Keep the preference local to these selections. The only added state is the cache-entry boolean, which expires with the pong. Preserve saved peer timestamps, live connections, ping timing, TTLs, forwarding and cached payload bytes.

## Verification

Extend the existing tests with mixed and vendorless inputs. Put NIUM just beyond each cutoff to prove ordering happens before truncation. Cover a relayed pong whose vendor differs from its sender, malformed `VC`, eviction, requester exclusion and the reply budget. Exercise the pong round trip in a local integration test. Run `bun run verify`.
