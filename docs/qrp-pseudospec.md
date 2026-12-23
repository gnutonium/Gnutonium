# How peers find shared files

The Query Routing Protocol (QRP) helps peers decide where to send searches. Each peer describes the keywords in its shared files using a compact table. A match tells a peer that forwarding the search might turn up a file. The computer sharing the file checks the actual search terms.

If a file you added is missing from searches, run `rescan` and check `shares`. A file listed there is available locally. Other peers may need time to receive the updated table.

## Reading a connection log

Use `monitor on` to see new connections and routing messages. Use `monitor off` when you're done.

| Message                              | Meaning                                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `X-Query-Routing`                    | The peer advertises support for query routing.                                                 |
| `ROUTE_TABLE_UPDATE`                 | The peer is sending a new table or changing an existing one.                                   |
| `No QRP RESET received before PATCH` | A peer tried to update a table before telling the receiver its size. The connection may close. |

A reset establishes the table size and the value for unreachable entries. A patch can span several messages. The receiver needs all the parts in order to apply the update. A reset with zero entries is invalid.

The [original QRP specification](https://github.com/gnutonium/Gnutonium/blob/main/docs/QRP) includes the message layout and worked examples.
