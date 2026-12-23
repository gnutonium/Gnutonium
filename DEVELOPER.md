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

Register listeners with `node.subscribe()` or pass `onEvent` to the constructor. Check `event.type` to access the corresponding fields. Listeners run synchronously, so keep callbacks short and handle errors from any asynchronous work they start.

| Event                                             | When it fires                                            |
| ------------------------------------------------- | -------------------------------------------------------- |
| `PEER_CONNECTED`, `PEER_DROPPED`                  | A peer joins or leaves.                                  |
| `QUERY_RESULT`                                    | A result arrives in `event.hit`.                         |
| `DOWNLOAD_QUEUED`, `DOWNLOAD_STARTED`             | A download enters the queue or begins a transfer.        |
| `DOWNLOAD_SUCCEEDED`                              | The file is ready at `event.destPath`.                   |
| `DOWNLOAD_FAILED`, `DOWNLOAD_VERIFICATION_FAILED` | A transfer failed or the file didn't match its checksum. |
| `SHARES_REFRESHED`                                | Gnutonium rescanned the shared folder.                   |
| `MAINTENANCE_ERROR`                               | Background work failed.                                  |

## Settings and shared files

Use `node.getStatus()` for counts, `node.getNetworkStatus()` for connectivity and `node.getShares()` for shared files. After adding or removing a file, call `await node.refreshShares()` to update the list immediately.

The library uses camelCase for [settings](CLI.md#configuration). To start with a fixed role, pass `{ runtimeConfig: { mode: "leaf" } }` as the third argument to `GnutellaServent`.

Getters return copies. To change a setting and keep it for the next run, update the client and save.

```ts
node.updateRuntimeConfig({ downloadQueueSize: 3 });
await node.save();
```

If you're upgrading from 1.x, use these getters and actions in place of direct access to mutable fields. Existing settings, share indexes, downloads and partial files need no conversion.
