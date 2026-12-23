# Your first download

Start in a new folder. **Gnutonium shares the contents of `downloads/` in that folder**, including files you finish downloading.

[Windows](#windows) · [macOS](#macos) · [Linux](#linux) · [npm](#install-with-npm) · [Skip to your first search](#search-for-a-file)

## Windows

Save [Gnutonium for Windows x64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-windows-x64.exe) in a new folder. Open PowerShell there and run the app.

```powershell
.\gnutonium-windows-x64.exe
```

[Start searching](#search-for-a-file) · [Download for older x64 processors](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-windows-x64-baseline.exe)

## macOS

Save the version for your Mac in a new folder. Open Terminal there.

**[Apple silicon](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-darwin-arm64)**

```sh
chmod +x gnutonium-darwin-arm64
./gnutonium-darwin-arm64
```

**[Intel](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-darwin-x64)**

```sh
chmod +x gnutonium-darwin-x64
./gnutonium-darwin-x64
```

[Start searching](#search-for-a-file)

## Linux

Save [Gnutonium for Linux x64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-x64) in a new folder. Open a terminal there.

```sh
chmod +x gnutonium-linux-x64
./gnutonium-linux-x64
```

For another Linux build, use its filename in both commands.

| System        | Downloads                                                                                                                                                                                                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux         | [ARM64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-arm64) · [Older x64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-x64-baseline)                                                                                                             |
| Alpine (musl) | [x64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-x64-musl) · [ARM64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-arm64-musl) · [Older x64](https://github.com/gnutonium/Gnutonium/releases/latest/download/gnutonium-linux-x64-musl-baseline) |

[Start searching](#search-for-a-file)

## Install with npm

With Bun 1.4.4 or newer on your path, run these commands in a new folder.

```sh
npm install -g gnutonium
gnutonium
```

## Search for a file

Gnutonium connects automatically. Wait until the first number in the prompt is at least 1. For example, `[01/03 000]` means you're connected to one other person and can start searching.

Type `search` followed by a few words you expect to see in the filename.

```text
search linux iso
```

Wait a few seconds, then type `results`. The last number in the prompt shows how many results have come in. You can type `results` again as more arrive.

If nothing turns up, broaden the search to `search linux`. What's available depends on who is online and what they're sharing.

## Download a file

Find the file you want in the results and use the number in the **No** column. For a file numbered `2`, type this command.

```text
download 2
```

Type `downloads` to see progress. When the status says `complete`, open the `downloads/` folder where you started Gnutonium.

To check on an unfinished file, use the ID in the download list, such as `d1`.

| What you want to do             | Command     |
| ------------------------------- | ----------- |
| Find out why a download stopped | `info d1`   |
| Pause and keep your progress    | `pause d1`  |
| Continue or retry               | `resume d1` |

Type `quit` to close Gnutonium. Start it from the same folder next time so it can pick up interrupted downloads.

## Share a file

Copy the file into `downloads/` and type `rescan`. Type `shares` to check what other people can find. To stop sharing a file, move it out of `downloads/` and run `rescan` again.

[Browse someone's collection](CLI.md#browse-one-persons-files) · [Watch downloads in a second terminal](CLI.md#status-panel) · [All commands](CLI.md)
