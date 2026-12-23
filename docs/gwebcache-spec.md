# How Gnutonium finds peers

A Gnutella Web Cache (GWebCache) is a directory of peer addresses. It gives Gnutonium places to try when joining the network. Searches and downloads go through peers.

You can usually leave `config.gwebcaches` alone. Gnutonium supplies defaults when the list is missing or empty. A cache can suggest other caches as well as peers.

If `peers` stays empty and you know someone running a client, use `connect` with their IP address and port. See [Connect to peers](../CLI.md#connect-to-peers).

## Reading a cache response

Gnutonium requests version 2 records for the `gnutella` network. A lookup uses `get=1` to request peers and cache URLs, `ping=1` to identify the cache and `getvendors=1` to request client names. An update uses `update=1` with an `ip` or `url` to report.

Each line starts with a record type. A response might look like this.

```text
I|pong|Example Cache|gnutella
H|203.0.113.10:6346|120
U|https://cache.example.org/|3600
```

| Record       | Contents                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `H`          | Peer address and age in seconds. Optional fields include cluster, leaf count, vendor and uptime. |
| `U`          | Another cache URL and its age in seconds.                                                        |
| `I\|pong`    | Cache name and supported networks.                                                               |
| `I\|update`  | Whether the cache accepted an update, with any warning.                                          |
| `I\|warning` | A message from the cache, such as a request to wait before trying again.                         |

An HTTP success alone doesn't tell you if the cache accepted an update. Check for `I|update|OK`. The [library](../DEVELOPER.md) exposes `parseGWebCacheResponse` through `gnutonium/gwebcache` for reading these records.
