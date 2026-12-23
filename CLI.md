# Gnutonium command guide

[First download](QUICKSTART.md) · [Search](#find-files) · [Downloads](#manage-downloads) · [Sharing](#share-files) · [Connections](#connect-to-peers) · [Settings](#configuration) · [Scripts](#scripted-usage)

## Start Gnutonium

Run these commands in your terminal. If you downloaded the app, replace `gnutonium` with the path to your executable.

| Command                        | What it does                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `gnutonium` or `gnutonium run` | Connect and open the prompt. The first run creates your settings and folders. |
| `gnutonium init`               | Set up your settings and folders without connecting.                          |
| `gnutonium status`             | Watch downloads in a [second terminal](#status-panel).                        |
| `gnutonium --help`             | Show startup options.                                                         |
| `gnutonium --version`          | Print the installed version.                                                  |

Start in the same directory each time. To use settings from another folder, add `--config` to the command, for example `gnutonium run --config my-files/gnutella.json`.

**Gnutonium shares the downloads folder by default.** Check its contents before connecting.

## Find files

Type these commands at the Gnutonium prompt. Press **Tab** for suggestions, including the IDs you can use. Type `help` for a command list.

| Command            | What you get                                                    |
| ------------------ | --------------------------------------------------------------- |
| `search linux iso` | A new search, such as `q1`. You can also use `query linux iso`. |
| `queries`          | Open searches and how many matches each has.                    |
| `results`          | Files grouped by search, with a number beside each file.        |
| `results q1`       | Just the files from search `q1`.                                |
| `info 2`           | The size, source and other details of result 2.                 |
| `magnet 2`         | A magnet link for result 2.                                     |
| `clear q1`         | Close search `q1` and remove its results.                       |
| `clear`            | Close all searches. Downloads keep running.                     |

If you have no peers yet, wait for a connection and repeat your search. Once you see a search ID, you can run `results` again as more replies arrive.

### Browse one person's files

If you like a file in the results, you can ask the person sharing it what else they have.

1. Type `info 2`, replacing `2` with the file's result number.
2. Copy the address and port on the `source` line. If it says `203.0.113.10:6346`, type `browse 203.0.113.10:6346`.
3. Type `results` to see the listing. Download any file by its result number.

To browse someone you're already connected to, type `peers` and use an ID from the first column, such as `browse p1`.

## Manage downloads

Use the **result number** to start a download. Gnutonium gives the download its own **ID** so you can manage it even after you close the search.

| Command          | What it does                                                      |
| ---------------- | ----------------------------------------------------------------- |
| `download 2`     | Queue result 2.                                                   |
| `downloads`      | List downloads with their IDs, progress and status.               |
| `info d1`        | Show the save location, sources and any errors for download `d1`. |
| `pause d1`       | Stop temporarily and keep the partial file.                       |
| `resume d1`      | Continue a paused download or retry a failed one.                 |
| `clear complete` | Remove finished downloads from the list and keep the files.       |
| `remove d1`      | Remove the download and delete its incomplete file, if any.       |

**Removing a download deletes unfinished work immediately.** Use `pause` if you want to continue later. `clear d1` does the same thing as `remove d1`.

### Choose where to save a file

Finished files normally go in `downloads`. To pick a different name or folder for a single result, put the path after the number. Quote paths with spaces.

```text
download 2 "Images/Linux desktop.iso"
```

Relative paths start in the directory where you launched Gnutonium. On Windows, use forward slashes in paths at the prompt. Choose a new filename unless you're resuming the same file. Gnutonium accepts an existing file only if it’s a regular file with a single link, smaller than the expected download and unused by other jobs. Removing the unfinished job deletes that partial file.

### Work with several items at once

Choose individual files with commas or a range with a dash. For searches and downloads, include the letter at both ends of the range.

| Example                   | What it does                                |
| ------------------------- | ------------------------------------------- |
| `download 1,3-5`          | Download results 1, 3, 4 and 5.             |
| `results q1,q3`           | Show two searches together.                 |
| `pause d1-d3`             | Pause downloads d1 through d3.              |
| `downloads active,queued` | List files in progress or waiting to start. |
| `resume paused`           | Continue every paused download.             |

Use `download 2,3` for two files. A space changes the meaning. `download 2 3` saves result 2 to a file named `3`.

Ranges skip gaps. If you name a missing ID individually, Gnutonium stops before making any changes. If several results point to the same file, they can become sources for a single download.

### Check a download's status

| Status                | What it means                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `queued`              | Waiting for a free slot or another attempt.                                                                                    |
| `active`              | Trying to get the file from a peer.                                                                                            |
| `paused`              | Waiting for you to run `resume`.                                                                                               |
| `verifying`           | Checking the downloaded file.                                                                                                  |
| `complete`            | The file is ready. Use `info d1` to find it.                                                                                   |
| `failed`              | Transfers stopped. Check `info d1` for the error and retry with `resume d1`.                                                   |
| `verification_failed` | The file didn't match the expected checksum (shown as **Mismatch** in the panel). Resuming discards that copy and starts over. |

To find both kinds of failure, use `downloads failed,verification_failed`.

### Clear a list

Check the list with `downloads` or `queries` first. A status after `clear` applies to downloads. Include `searches` to close searches by status.

| Command                 | Effect                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `clear searches failed` | Close failed searches. Search filters also include `active` and `complete`.                                          |
| `clear searches all`    | Close every search, just like `clear`.                                                                               |
| `clear downloads all`   | Cancel all downloads and clear the list. **Deletes every incomplete file in the list.** Finished files stay on disk. |

## Status panel

Keep Gnutonium running. In a second terminal, use the same folder and config file to run `gnutonium status`. The panel updates every second. Widen the terminal to see file sizes and estimated time remaining.

Use **↑** and **↓** or **k** and **j** to scroll, **Page Up** and **Page Down** to move a page, and **Home** and **End** to jump to either end. Press **q** to close just the panel.

For a log in the main window, type `monitor downloads`. Use `monitor on` for all activity and `monitor off` to stop logging.

## Share files

Put files you want to share in the downloads folder shown at startup. Move files out to stop sharing them. Run `rescan` to pick up changes immediately and `shares` to review the list.

A search can match names and paths inside a shared ZIP. The entire archive is available for download.

## Connect to peers

Gnutonium finds peers automatically. At the prompt, `status` shows your connection count, the address other peers see and whether they can reach you. If reachability is `unknown`, Gnutonium hasn't confirmed an incoming connection yet. You can still search once you have a peer.

| Command                     | What it does                                                            |
| --------------------------- | ----------------------------------------------------------------------- |
| `peers`                     | List connected peers and their addresses.                               |
| `connect 203.0.113.10:6346` | Connect to a known peer. Substitute its IP address and port.            |
| `ping`                      | Ask nearby peers to respond. Use `ping 2` to reach up to two hops away. |
| `block 203.0.113.10`        | Disconnect peers at this address and block future connections.          |
| `blocked`                   | List blocked addresses.                                                 |
| `unblock 203.0.113.10`      | Allow connections to the address again.                                 |

In the `peers` table, **O** means outgoing and **I** means incoming. **Z** indicates [compression](docs/compression-pseudospec.md), **L** indicates TLS and **U** marks an ultrapeer that relays traffic.

Type `save` to write settings and remembered peers to disk immediately. Use `quit` or `exit` to shut down.

## Configuration

Quit Gnutonium before editing `gnutella.json`. Change the fields inside `config`, leave `state` for Gnutonium to manage, then start the app again.

### Folders and download limits

| Setting                        | When to change it                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `downloads_dir`                | Choose the folder to share and receive finished files. Defaults to `downloads`.                         |
| `incomplete_downloads_dir`     | Choose where to keep unfinished files. Defaults to `incomplete`. Keep it outside the shared folder.     |
| `data_dir`                     | Choose where Gnutonium keeps its lists of files and downloads. Defaults to the config file's directory. |
| `download_queue_size`          | Limit simultaneous downloads. The default is 6.                                                         |
| `download_max_active_per_host` | Limit downloads from one computer. The default is 2.                                                    |
| `verify_downloads`             | Leave this set to `true` to check files when a peer supplies a SHA-1 checksum.                          |

Relative folder paths start at `data_dir`. If you change it, check both download paths too. Absolute paths still point to the same folders. Changing a setting doesn't move existing files.

### Network settings

The default `mode` is `"auto"`. You start as a leaf. If other peers can reach you and your computer has enough resources, Gnutonium can become an ultrapeer and relay traffic for others. Choose `"leaf"` to avoid relaying or `"ultra"` to always act as an ultrapeer.

- `listen_ip` and `listen_port` control where Gnutonium accepts connections. The default IP, `0.0.0.0`, listens on all local IPv4 interfaces.
- `advertised_ip` and `advertised_port` tell peers how to reach you if your public address or port differs.
- `max_ultrapeer_connections` defaults to 3 as a leaf and 40 as an ultrapeer. Remove a fixed limit to use these defaults. `max_leaf_connections` defaults to 100 as an ultrapeer.

## Scripted usage

In a terminal, use one `--exec` per command. This example waits for connections, starts a search, waits for replies and prints the results.

```sh
gnutonium run \
  --exec 'sleep 5' \
  --exec 'search linux iso' \
  --exec 'sleep 5' \
  --exec 'results' \
  --exec 'quit'
```

Increase the waits if connections or results take longer. `sleep` accepts fractions of a second. Commands run in order, even after an error. End with `quit` if you want Gnutonium to close.
