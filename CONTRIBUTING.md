# Contributor Guide

## Run from source

Use Bun 1.4.4 or newer. From the repository root, choose an empty data directory so the test client shares only the files you put there.

```sh
bun install
bun run bin/gnutonium.ts init --config ../gnutonium-data/gnutella.json
bun run bin/gnutonium.ts run --config ../gnutonium-data/gnutella.json
```

See the [command guide](CLI.md) for the interactive session and the [library guide](DEVELOPER.md) for the TypeScript API.

## Reading the Protocol Implementation

Start at [servent.ts](src/servent.ts). Its constructor connects the services.
`start()` and `stop()` show their lifecycles. The CLI enters through
[bin/gnutonium.ts](bin/gnutonium.ts), while library consumers enter through
[src/protocol.ts](src/protocol.ts).

The source tree groups runtime code with the decisions and types it owns:

```text
src/
  servent.ts             Application composition and public actions
  protocol.ts            Public library exports
  cli.ts and cli/        Commands, output, and interactive monitoring
  connections/           Dialing, ingress, handshakes, and peer sessions
    policy/              Handshake headers, capabilities, and admission rules
    topology/            Peer roles and connection-slot decisions
  routing/               Descriptor dispatch, forwarding, and return routes
    descriptors/         Duplicate, lifetime, response-route, and pong rules
    qrp/                 Query Routing Protocol tables, hashes, and patches
  search/                Search sessions, query interpretation, isolated results
  shares/                Catalog, matching, hashing, and share-index storage
  transfers/             HTTP, browse, direct downloads, and push callbacks
  downloads/             Job queue, retries, verification, and job storage
  discovery/             Remembered peers and local endpoint observations
    gwebcache/           Bootstrap and cache reporting
  config/                Configuration, saved documents, and peer-state format
  wire/                  Message encoders/decoders, headers, URNs, and GUIDs
  transport/             Socket ownership and shared socket operations
```

`types.ts`, `const.ts`, and `shared.ts` contain shared contracts, constants,
and generic helpers. Connection types live in `connections/types.ts`, wire
formats in `wire/types.ts`, and HTTP session state in
`transfers/session_types.ts`. Package export paths remain `gnutonium`,
`gnutonium/types`, `gnutonium/gwebcache`, and `gnutonium/query-routing`.

Follow one flow at a time:

1. **Local files to search results:** [shares/library.ts](src/shares/library.ts)
   scans files and maintains stable indexes and cached hashes. Catalog
   publication updates local QRP. [search/service.ts](src/search/service.ts)
   manages searches; [search/results.ts](src/search/results.ts) stores results.
2. **A query across the network:** begin with [search/service.ts](src/search/service.ts)
   and [routing/origin.ts](src/routing/origin.ts), then follow packet dispatch and
   query/hit handlers in [routing/messages.ts](src/routing/messages.ts).
   [routing/queries.ts](src/routing/queries.ts) chooses peers using the pure
   routing rules; [routing/qrp_exchange.ts](src/routing/qrp_exchange.ts)
   exchanges their QRP tables. Original payloads remain available for forwarding.
3. **An incoming connection:** `handleProbe()` in
   [connections/handshake.ts](src/connections/handshake.ts) classifies Gnutella,
   HTTP, and GIV. After negotiation, [connections/session.ts](src/connections/session.ts)
   owns compression, listeners, and timers, while
   [connections/transport.ts](src/connections/transport.ts) frames descriptors
   and calls the router. [wire/codec.ts](src/wire/codec.ts) defines their bytes.
4. **A download:** `queueDownloadResult()` resolves the selected hit before
   calling [downloads/manager.ts](src/downloads/manager.ts). The queue owns
   scheduling, retries, pause, verification, and incomplete-file recovery.
   [transfers/download.ts](src/transfers/download.ts) owns direct and push
   transport. PUSH registers a callback, the router sends its descriptor,
   and GIV hands the socket to an HTTP download session.
5. **Discovery and saving:** [discovery/runtime.ts](src/discovery/runtime.ts)
   coordinates remembered peers and GWebCache work.
   [discovery/local_address.ts](src/discovery/local_address.ts) owns endpoint
   confidence. [config/runtime.ts](src/config/runtime.ts) provides detached
   settings; [config/document.ts](src/config/document.ts) loads and saves the
   existing document format. Share and download stores live in their respective folders.

Gnutonium identifies itself with vendor code `NIUM`. When space is limited, it prioritizes eligible Gnutonium peers in [cache lookups](src/discovery/gwebcache/bootstrap.ts), [handshake referrals](src/connections/handshake.ts) and [cached pong replies](src/routing/descriptors/pong_cache.ts).

## Working on the CLI

[Command definitions](src/cli/commands.ts) supply the parser, help text and tab completion. Both interactive input and `--exec` go through the [command runner](src/cli/runner.ts). When changing a command, check both paths and update the [command guide](CLI.md).

## Check a change

- Run `bun run imports:organize` to sort imports and format TypeScript. Use `bun run imports:check` to check without writing.
- Run `bun run verify` for the full test suite and standalone builds. To extend the ten-minute deadline, use `GNUTONIUM_VERIFY_TIMEOUT_SEC=900 bun run verify`.
- Unit tests mirror the source folders under `tests/unit/`. Cross-module tests live in `tests/unit/servent/`, with shared fixtures in `tests/helpers/`.
- [Protocol integration tests](tests/integration/protocol.test.ts) run small local networks. [GTK-Gnutella interoperability checks](tests/interop/README.md) run separately.

The terminal tests use local peers and temporary directories. They run on Linux and macOS. To check a compiled binary, set `GNUTONIUM_CLI_BINARY` to its absolute path.

```sh
GNUTONIUM_CLI_BINARY="$PWD/dist/gnutonium-linux-x64" bun test tests/integration/cli.test.ts tests/integration/cli_pty.test.ts
```

## Deployment notes

The Docker image runs as UID/GID `65532:65532`. Mount a named volume at `/data` or grant that user write access to the bind-mounted directory.

On an Ubuntu load-test host, `scripts/digital-ocean.sh` defaults to TCP port 6346. When invoked as root, it installs the runtime under `/opt/gnutonium` and runs the client as `gnutonium` with state in `/var/lib/gnutonium`. Use `GNUTONIUM_USER`, `GNUTONIUM_RUNTIME_ROOT`, `GNUTONIUM_STATE_DIR` and `CONFIG_PATH` to override these defaults. The service account needs access to the settings directory.
