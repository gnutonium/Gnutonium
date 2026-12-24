# Gnutonium

<img src="logo.png" alt="Gnutonium logo" width="520">

Gnutonium is a terminal client for the [Gnutella](https://rickcarlino.com/notes/p2p/gnutella-explanation.html) P2P network.

**Get started** · [Windows](QUICKSTART.md#windows) · [macOS](QUICKSTART.md#macos) · [Linux](QUICKSTART.md#linux) · [npm](QUICKSTART.md#install-with-npm) · [All releases](https://github.com/gnutonium/Gnutonium/releases)

[![Gnutonium showing download progress, speed and time remaining](status-screenshot.png)](CLI.md#status-panel)

## LOOKING FOR THE DESKTOP VERSION? 👀

This repository is for the CLI version of the app and the shared library.

If you are looking for the Desktop version, please see [Gnutonium Desktop](https://github.com/gnutonium/Gnutonium-Desktop)

<center>
  <a href="https://github.com/gnutonium/Gnutonium-Desktop">
    <img alt="Gnutonium Desktop Screenshot" src="./desktop.png" />
  </a>
</center>

## Search and download

Once you're connected, type `search` followed by a few words from the filename. Give the network a few seconds to respond, then type `results`.

For example, a community Linux project might share its server and desktop installers on Gnutella.

```text
[01/03 000] search linux iso
q1: "linux iso"

[01/03 002] results
q1: "linux iso"
No      Size  File
--  --------  ---------------------------------
 1    1.2 gb  community-linux-server-amd64.iso
 2    2.4 gb  community-linux-desktop-amd64.iso
```

Type `download 2` for the desktop installer or `download 1,2` for both. Use `downloads` to check progress. Finished files go in `downloads/`.

## Share your files

**Gnutonium shares the contents of `downloads/` by default, including finished downloads.** To share your own files, copy them into that folder and type `rescan`. Move files out and run `rescan` again to stop sharing them.

[Quickstart](QUICKSTART.md) · [Download monitor](CLI.md#status-panel) · [Command guide](CLI.md) · [TypeScript library](DEVELOPER.md) · [Query middleware](DEVELOPER.md#moderate-queries-and-search-results) · [GPL v3](LICENSE)
