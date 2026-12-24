# Use Gnutonium in a TypeScript app

Install the package with `npm install gnutonium`. Run your app with Bun 1.4.4 or newer. For terminal commands, see the [CLI guide](CLI.md).

## Search when a peer connects

Save this example as `search.ts` and run `bun search.ts` in a fresh folder. The client shares the contents of `downloads` beside its settings file.

```ts
import { GnutellaServent, loadDoc } from "gnutonium";

const configPath = "./gnutella.json";
const doc = await loadDoc(configPath);
const node = new GnutellaServent(configPath, doc);

let searchId: string | undefined;
const unsubscribe = node.subscribe((event) => {
  if (event.type === "PEER_CONNECTED" && !searchId) {
    searchId = node.sendQuery("linux iso")?.id;
  }
  if (event.type === "QUERY_RESULT") {
    console.log(event.hit.resultNo, event.hit.fileName);
  }
});

try {
  await node.start();
  await Bun.sleep(30_000);
  if (!searchId) console.log("No peer connected within 30 seconds.");
} finally {
  unsubscribe();
  await node.stop();
}
```

`loadDoc()` creates the settings file if needed. `start()` begins looking for peers. A search sent before the first connection returns `undefined`, so the example waits for `PEER_CONNECTED`. Increase the wait if you need more time for replies.

Use `node.stop()` to close connections and save state. Call `node.save()` to save while the client keeps running.

## Work with searches

Use the full `search.id` with library methods. The short names such as `q1` belong to the terminal.

```ts
const search = node.sendQuery("linux desktop");
if (search) {
  await Bun.sleep(5000);
  const results = node.getResults(search.id);
  for (const hit of results) console.log(hit.resultNo, hit.fileName);
}
```

| Action                                    | Method                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| List searches and match counts            | `node.getSearches()`                                                       |
| Inspect a numbered result                 | `node.getResult(2)`                                                        |
| Browse a peer listed by `node.getPeers()` | `await node.browsePeer("p1")`, then pass the returned ID to `getResults()` |
| Close one search                          | `node.clearResults(search.id)`                                             |
| Close all searches                        | `node.clearResults()`                                                      |

## Download a result

Pass the number of a result that you want to download. You can supply a destination path as a second argument.

```ts
const job = await node.downloadResult(2);
console.log(job.id, job.status, job.destPath);
```

The call returns when Gnutonium queues the file or adds a source to an existing download. Keep the client running for the transfer. Closing the search leaves the download in place.

Use `node.getDownloadJobs()` to check progress across restarts. Each action takes a single job ID.

| Action                                          | Method                              |
| ----------------------------------------------- | ----------------------------------- |
| Keep the partial file and pause                 | `await node.pauseDownload(job.id)`  |
| Continue or retry                               | `await node.resumeDownload(job.id)` |
| Remove the entry and delete any incomplete file | `await node.removeDownload(job.id)` |

Finished files stay on disk. Retrying a download with status `verification_failed` discards the mismatched file and starts over. See [download statuses](CLI.md#check-a-downloads-status).

## Follow activity

Register listeners with `node.subscribe()` or pass `onEvent` to the constructor. Check `event.type` to access the corresponding fields. Listeners may be async. The library invokes them immediately and reports rejections through `LISTENER_ERROR`. Routing continues without waiting for observers. Use middleware when an operation must wait for your code.

| Event                                             | When it fires                                            |
| ------------------------------------------------- | -------------------------------------------------------- |
| `PEER_CONNECTED`, `PEER_DROPPED`                  | A peer joins or leaves.                                  |
| `QUERY_RESULT`                                    | A result arrives in `event.hit`.                         |
| `DOWNLOAD_QUEUED`, `DOWNLOAD_STARTED`             | A download enters the queue or begins a transfer.        |
| `DOWNLOAD_SUCCEEDED`                              | The file is ready at `event.destPath`.                   |
| `DOWNLOAD_FAILED`, `DOWNLOAD_VERIFICATION_FAILED` | A transfer failed or the file didn't match its checksum. |
| `SHARES_REFRESHED`                                | Gnutonium rescanned the shared folder.                   |
| `MAINTENANCE_ERROR`                               | Background work failed.                                  |

## Moderate queries and search results

Use `node.on(type, listener)` for a typed observation and `node.use(hook, handler, { id })` for a policy decision. Both return a removal function. Register policies before calling `start()`. Each operation runs the handlers registered when its chain began, in registration order. Removing a handler affects future operations.

### How policy interacts with query routing

A policy decides whether this node will answer or forward a search. The [Query Routing Protocol (QRP)](docs/qrp-pseudospec.md) helps select peers that may have a match. A policy can decline a matching query. Allowing one keeps the usual peer selection and hop limits in effect. Incoming query policies leave advertised routing tables and forwarded QUERY payloads unchanged.

- A peer's search runs `query.incoming` once, even if the node forwards it to several peers. Relaying never invokes `query.outgoing`.
- A local `sendQueryAsync()` or `sendQuery()` runs `query.outgoing` once when peers are available. The hook and `QUERY_SENT` report the TTL capped by the node's configured maximum. Use `PEER_MESSAGE_SENT` for each actual transmission.
- A reply destined for another peer runs `queryHit.incoming` with `destination === "forward"`. Only replies to local searches and browse requests run `search.result`.

### Decline an incoming query

This example accepts a decision function from your application. It can use local rules or an asynchronous classifier. Only an explicit `"allow"` continues processing.

```ts
import type { GnutellaServent } from "gnutonium";

function moderate(
  node: GnutellaServent,
  decide: (
    search: string,
    urns: readonly string[],
    signal: AbortSignal,
  ) => Promise<"allow" | "deny">,
) {
  return node.use(
    "query.incoming",
    async (ctx, next) => {
      const { search, urns } = ctx.query;
      const verdict = await decide(search, urns, ctx.signal);
      if (verdict !== "allow") {
        ctx.log.info("Declined a query", { hops: ctx.hops });
        return ctx.drop("Local content policy");
      }
      return next();
    },
    { id: "local-moderation" },
  );
}
```

A dropped query stops here. The node creates no return route, searches no local shares, sends no answer and forwards nothing. The descriptor stays in the duplicate cache. The peer stays connected and its other traffic continues. `ctx.peer` identifies the immediate sender, which may be relaying someone else's search.

Use `return next()` to continue or `return ctx.drop(reason)` to stop. `next()` records the decision and returns `void`. The next handler starts after the current handler finishes. Use events to observe the outcome. Each handler gets its own detached, read-only view of the input.

An explicit drop wins over `next()`. Returning without a decision drops the operation. Throwing, rejecting or calling `next()` twice fails the operation and emits `MIDDLEWARE_ERROR`.

To answer only from local shares, call `ctx.preventRelay()` and then `next()`. To suppress local answers while allowing normal routing, call `ctx.preventResponse()` and then `next()`. Later policies cannot undo either restriction. Protocol checks, duplicate suppression and routing rules still apply.

### Await plugin work

All seven hooks accept synchronous or async handlers. Return the promise or await the work inside your handler. Even if you call `next()` early, the chain waits for your handler to finish. A rejection stops the operation.

Use `await node.sendQueryAsync()` in a plugin host. It resolves with a search session after approval, or `undefined` if the search was dropped or no peers were available. Existing callers can keep using `sendQuery()` with synchronous outgoing handlers. If an outgoing handler returns a promise during `sendQuery()`, the library cancels the search and throws an error directing you to `sendQueryAsync()`. A plugin may already have started work by then.

This example waits for a disk write before allowing an outgoing query. The log omits search text.

```ts
import { writeFile } from "node:fs/promises";

node.use("query.outgoing", async (ctx, next) => {
  await writeFile("queries.log", ctx.descriptorIdHex + "\n", {
    flag: "a",
    signal: ctx.signal,
  });
  return next();
});

const session = await node.sendQueryAsync("linux iso");
```

A pending decision leaves the socket reader free to handle other messages. File policies run in record order within each packet. Independent packets can finish out of order. `browsePeer()` waits for its packet and result policies before returning the final count. `refreshShares()` waits for share policies before publishing the catalog.

### Limit asynchronous decisions

These defaults apply per node.

```ts
const node = new GnutellaServent(configPath, doc, {
  middleware: { maxPending: 32, timeoutMs: 5000 },
  downloadReviewTimeoutMs: 60000,
});
```

The middleware limits apply independently to each hook except `download.complete`, which uses the download manager's concurrency and review timeout. Each deadline covers one entire handler chain. For per-file hooks, each file gets its own deadline. Excess operations are dropped immediately. Set `queryModeration` with either limit to override it for `query.incoming` alone.

Every hook receives `ctx.signal`. Timeout or shutdown aborts outstanding decisions and discards late approvals. Disconnecting a peer cancels its pending incoming query, packet and relay decisions. Clearing a search cancels its pending outgoing and result decisions. Pass the signal to your storage or classifier when supported. Cancellation cannot undo external writes that already happened.

Synchronous code runs on the network event loop, so move expensive computation off that thread. Query text and URNs come from peers. Treat them as untrusted data and consider privacy before sending them to an external service.

### Filter packets and individual results

| Hook                   | Input and effect of a drop                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query.incoming`       | Inspect `query`, `peer`, `ttl` and `hops` before answering or relaying a valid incoming query.                                                                                                                         |
| `query.outgoing`       | Inspect the parsed outgoing `query` and `ttl`. A drop removes the provisional search and resolves `sendQueryAsync()` with `undefined`.                                                                                 |
| `queryHit.incoming`    | Inspect `packet.results`, `peer`, `ttl`, `hops` and `destination` (`local`, `forward` or `browse`). Reject the entire packet before push routing, forwarding or local delivery.                                        |
| `search.result`        | Inspect a single `hit` and its session `kind` (`query` or `browse`). A rejected file gets no result number and never appears in counts, `getResults()` or `QUERY_RESULT`. Other files in the packet continue normally. |
| `queryHit.relayResult` | Inspect a single `hit` being forwarded. A drop excludes only this record from the relay.                                                                                                                               |
| `share.index`          | Inspect a local `file` before adding it to the catalog. A drop keeps it private.                                                                                                                                       |
| `download.complete`    | Inspect a staged download. A drop pauses the job before the final move.                                                                                                                                                |

```ts
const blocked = new Set<string>(); // Populate with normalized SHA1 URNs.
const removeFilter = node.use(
  "search.result",
  (ctx, next) => {
    const urn = ctx.hit.sha1Urn;
    if (urn && blocked.has(urn)) return ctx.drop("Blocked hash");
    return next();
  },
  { id: "hash-guard" },
);
```

### Exclude executables from local results

Register this filter to exclude files ending in `.exe` regardless of case. If a packet contains both `setup.EXE` and `manual.pdf`, the PDF still appears with its original network file index. The filter applies to future results in all search and browse sessions. Previously stored results and queued jobs are unaffected.

```ts
const isExe = (name: string) => /\.exe$/i.test(name);
const removeLocalFilter = node.use(
  "search.result",
  (ctx, next) => {
    if (isExe(ctx.hit.fileName)) return ctx.drop("Executable");
    return next();
  },
  { id: "no-exe" },
);
```

Filename and hash policies inspect peer-supplied metadata. A file can have a misleading extension. Use `download.complete` to inspect actual bytes.

### Apply a policy to relays or shared files

These registrations are independent of the local result filter. Enable each one only where you want the policy to apply.

```ts
node.use("queryHit.relayResult", (ctx, next) => {
  if (isExe(ctx.hit.fileName)) return ctx.drop("Skip this relay result");
  return next();
});

node.use("share.index", (ctx, next) => {
  if (isExe(ctx.file.name)) return ctx.drop("Keep this file private");
  return next();
});
```

`queryHit.incoming` sees the original packet first. For forwarded packets, `queryHit.relayResult` then runs once per file. If every file is rejected, the node sends nothing and creates no push route. When some files remain, the node updates the result count and frame length, retaining each allowed record's original bytes, order, file index and extensions. It preserves the sender ID and packet trailer verbatim. Opaque vendor metadata in that trailer may still refer to removed files. Drop the whole packet if those references matter.

`share.index` sees the file name, relative path (`rel`), size and modification time (`mtimeMs`). A drop excludes the file before hashing, ZIP indexing, QRP publication, search matching, browsing and share lookup. It leaves the file on disk. Register before startup or call `await node.refreshShares()` after changing the policy. The previous catalog remains active until that refresh finishes.

### Share only a public folder

For a private-by-default library, register this policy before `start()` on every run. Only files beneath `Public/` inside `downloadsDir` enter the shared catalog. New downloads saved elsewhere stay private even after they pass a scanner. The path is relative to `downloadsDir`, uses forward slashes and is case-sensitive in this example.

```ts
node.use(
  "share.index",
  (ctx, next) => {
    if (ctx.file.rel.startsWith("Public/")) return next();
    return ctx.drop("Outside the public folder");
  },
  { id: "public-only" },
);
```

The rule applies to all peers. After a successful refresh, peers cannot fetch an excluded file from the catalog using a previously advertised index or hash. Index numbers can be reassigned, and an identical copy inside the public folder is still available. Changing the policy does not recall previous advertisements, stop transfers already underway or remove copies from other peers. The policy lives in your application. Other clients opening the same folder need their own sharing rules.

### Review downloads before release

The application supplies the scanner. A reviewer can read the staged file after the library checks its size and performs any configured hash verification. Check the scanner's verdict before calling `next()`.

```ts
function installReview(
  node: GnutellaServent,
  scan: (
    path: string,
    signal: AbortSignal,
  ) => Promise<"clean" | "blocked">,
) {
  return node.use(
    "download.complete",
    async (ctx, next) => {
      const verdict = await scan(ctx.incompletePath, ctx.signal);
      if (verdict !== "clean") return ctx.drop("Needs review");
      return next();
    },
    { id: "scanner" },
  );
}
```

- Register the reviewer before starting transfers. Use an incomplete directory outside the shared folder and a new destination. In-place partial downloads are incompatible with review.
- The job stays in `verifying` while the reviewers run. `downloadReviewTimeoutMs` sets a single deadline for the chain, defaulting to 60,000 ms. Pass `ctx.signal` to your scanner for cancellation. Reviewers should leave file contents and paths unchanged.
- A rejection, error or timeout pauses the job with a reason and emits `DOWNLOAD_HELD`. The file stays staged. The node emits `DOWNLOAD_SUCCEEDED` only after release.
- The queue remembers pending review across restarts. `resumeDownload(jobId)` rechecks the staged file with the currently registered reviewers without downloading it again. A pending review with no reviewers stays on hold. The host is responsible for loading the intended policies on every startup.

### Library support for plugins

| Plugin                                    | Library entry points                                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hash Guard, spam filter, duplicate finder | Check `search.result` against a blocklist or hashes from `getShares()` and `getDownloadJobs()`.                                                                   |
| Query Guard, search insights              | Moderate with `query.incoming`, observe searches with `QUERY_RECEIVED` and count `QUERY_DROPPED` events.                                                          |
| Antivirus, share privacy                  | Review staged bytes with `download.complete` and control the catalog with `share.index`.                                                                          |
| Network inspector, peer reputation        | Observe peer connection, traffic and transfer events. Relay peers can differ from the original requester.                                                         |
| Auto downloader, download organizer       | Use `await sendQueryAsync()`, match `QUERY_RESULT` by query ID, choose a destination with `queueDownloadResult(resultNo, path)` and observe `DOWNLOAD_SUCCEEDED`. |
| Custom logger                             | Use `subscribe()` or `on()`, including `MIDDLEWARE_LOG` and policy decisions.                                                                                     |

The library supplies callbacks and events. The host owns plugin loading, permissions, policy settings and storage.

### Observe decisions and custom logs

```ts
node.on("QUERY_DROPPED", (event) => {
  console.log(event.hook, event.descriptorIdHex, event.reason);
});
node.on("MIDDLEWARE_LOG", (event) => {
  console.log(
    event.middlewareId,
    event.level,
    event.message,
    event.fields,
  );
});
```

- `QUERY_RECEIVED` reports parsed incoming searches before lifetime, term and policy checks. `QUERY_HIT_RECEIVED` reports a parsed, routable packet or browse packet before packet policy.
- `SHARE_FILTERED` reports share exclusions. `DOWNLOAD_HELD` identifies a held job by `jobId`.
- `QUERY_DROPPED`, `QUERY_HIT_DROPPED`, `RELAY_RESULT_FILTERED` and `SEARCH_RESULT_FILTERED` include the hook, descriptor ID, middleware ID and reason. These report policy decisions, including moderation limits. Protocol-level rejections are separate.
- `ctx.log.debug()`, `info()`, `warn()` and `error()` emit `MIDDLEWARE_LOG` with an optional record of scalar fields. Your application chooses where to display or persist logs. Set a stable `id` for attribution. The fallback is the handler name or `anonymous`.
- `MIDDLEWARE_ERROR` reports a failed handler. `LISTENER_ERROR` reports a thrown or rejected observer with its event type. Observer failures leave other listeners and routing active. Errors while handling `LISTENER_ERROR` are suppressed to avoid recursion.

## Settings and shared files

Use `node.getStatus()` for counts, `node.getNetworkStatus()` for connectivity and `node.getShares()` for shared files. After adding or removing a file, call `await node.refreshShares()` to update the list immediately.

The library uses camelCase for [settings](CLI.md#configuration). To start with a fixed role, pass `{ runtimeConfig: { mode: "leaf" } }` as the third argument to `GnutellaServent`.

Getters return copies. To change a setting and keep it for the next run, update the client and save.

```ts
node.updateRuntimeConfig({ downloadQueueSize: 3 });
await node.save();
```

If you're upgrading from 1.x, use these getters and actions in place of direct access to mutable fields. Existing settings, share indexes, downloads and partial files need no conversion.
