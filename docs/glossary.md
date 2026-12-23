# Gnutonium glossary

## Searches and files

| Term                  | Meaning                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Query**             | A search you start with `query`. Use `queries` to find its ID, such as `q1`.                                                     |
| **Result** or **hit** | A file offered by a peer. Use its number in `results` to inspect or download it.                                                 |
| **Download ID**       | A label such as `d1` for a transfer. You can still use it after closing the search.                                              |
| **Source**            | A peer offering a copy of a file. One download can have several sources.                                                         |
| **Share**             | A file other people can find and download from you. Type `shares` to see the list.                                               |
| **Magnet link**       | A link that identifies a file so a compatible app can look for copies.                                                           |
| **SHA-1 URN**         | A file identifier based on its contents. When available, Gnutonium uses it to check that a download matches the advertised file. |
| **Push**              | A transfer where the peer sharing the file connects back to the downloader.                                                      |

## Connections

| Term                   | Meaning                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| **Peer**               | Another computer on Gnutella. Connected peers have short IDs such as `p1`.                        |
| **Leaf**               | A peer that relies on ultrapeers to pass along searches.                                          |
| **Ultrapeer**          | A peer that forwards searches for others. See [network settings](../CLI.md#network-settings).     |
| **Reachability**       | Whether Gnutonium has confirmed that peers on the Internet can connect to you.                    |
| **Advertised address** | The IP address and port Gnutonium gives other peers so they can connect.                          |
| **Bootstrap**          | Finding the first peers to connect to, often through a [GWebCache](gwebcache-spec.md).            |
| **Ping / pong**        | A request for information about peers and the reply it receives.                                  |
| **TTL**                | Time to live, a limit on how many steps a message can travel between peers.                       |
| **QRP**                | The [Query Routing Protocol](qrp-pseudospec.md), which helps peers choose where to send searches. |
| **RX / TX**            | Messages received or sent, respectively, in the live log.                                         |
