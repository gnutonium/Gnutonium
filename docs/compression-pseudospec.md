# Peer connection compression

Gnutonium uses compression to reduce the bandwidth needed for searches and other network messages. It negotiates compression automatically with each peer.

Run `peers` and look for **Z** in the Flags column. It indicates compression on that connection. You can download files from peers with or without this flag. Compression here applies to network messages and leaves the files on disk unchanged.

## Reading a connection log

Type `monitor on` before connecting to a peer. Look for two headers in the handshake.

| Header                      | Meaning                                                |
| --------------------------- | ------------------------------------------------------ |
| `Accept-Encoding: deflate`  | The sender can receive compressed messages.            |
| `Content-Encoding: deflate` | The sender will compress messages after the handshake. |

Each direction is negotiated separately. The handshake itself stays uncompressed. Afterward, each compressed direction uses a continuous zlib stream, including message headers and bodies.

If a peer refuses a connection because it requires compression, Gnutonium can still connect to other peers. Use `monitor off` to hide the log.
