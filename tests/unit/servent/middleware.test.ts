import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import { HEADER_LEN, TYPE } from "../../../src/const";
import {
  defaultDoc,
  QrpTable,
  type GnutellaEvent,
  type QueryModerationOptions,
} from "../../../src/protocol";
import {
  buildHeader,
  encodeQuery,
  encodeQueryHit,
  parseHeader,
  parseQueryHit,
} from "../../../src/wire/codec";
import {
  makeHeader,
  makeNode,
  makePeer,
  makeShare,
  MockSocket,
  withTempDir,
} from "../../helpers/protocol";
import { TestServent } from "../../helpers/servent";
import { ManualTimers } from "../../helpers/timers";

function fixture(queryModeration?: QueryModerationOptions) {
  const path = "/tmp/gnutonium-middleware.json";
  const events: GnutellaEvent[] = [];
  const timers = new ManualTimers();
  const node = new TestServent(path, defaultDoc(path), {
    runtimeConfig: { nodeMode: "ultrapeer", enableQrp: false },
    onEvent: (event) => events.push(event),
    collaborators: { scheduler: timers.scheduler },
    queryModeration,
  });
  const source = makePeer("source");
  const target = makePeer("target");
  for (const peer of [source, target]) {
    peer.role = "ultrapeer";
    node.connections.peers.set(peer.key, peer);
  }
  node.shareLibrary.shares = [
    makeShare(1, "/synthetic/alpha.txt", "alpha.txt"),
  ];
  function receive(id: number, search = "alpha", ttl = 3) {
    const payload = encodeQuery(search);
    const header = parseHeader(
      buildHeader(Buffer.alloc(16, id), TYPE.QUERY, ttl, 1, payload),
    );
    node.router.handleDescriptor(source, header, payload);
    return header.descriptorIdHex;
  }
  function hits(id: string, names = ["alpha.scr", "alpha.txt"]) {
    const payload = encodeQueryHit(
      6346,
      "127.0.0.1",
      1,
      names.map((name, i) => makeShare(i + 1, "/synthetic/" + name, name)),
      Buffer.alloc(16, 3),
    );
    const header = parseHeader(
      buildHeader(Buffer.from(id, "hex"), TYPE.QUERY_HIT, 3, 1, payload),
    );
    node.router.handleDescriptor(source, header, payload);
  }
  const sent = () =>
    events
      .filter((e) => e.type === "PEER_MESSAGE_SENT")
      .map((e) => e.payloadType);
  return { node, events, source, target, receive, hits, sent, timers };
}

test("drop ends participation before routing, responding or running any later middleware", () => {
  const { node, events, receive, sent } = fixture();
  const calls: string[] = [];
  node.use("query.incoming", (ctx, next) => {
    calls.push(ctx.peer.key);
    Object.assign(ctx.query, { search: "changed" });
    next();
  });
  const remove = node.use(
    "query.incoming",
    (ctx) => {
      calls.push(ctx.query.search);
      ctx.log.info("moderated", { hops: ctx.hops });
      return ctx.drop("local policy");
    },
    { id: "moderator" },
  );
  node.use("query.incoming", (_ctx, next) => {
    calls.push("last");
    next();
  });
  const id = receive(1);
  receive(1);
  receive(2, "", 3);
  receive(3, "alpha", 16);
  expect(calls).toEqual(["source", "alpha"]);
  expect(node.router.queryRoutes.size).toBe(0);
  expect(sent()).toEqual([]);
  expect(events.filter((e) => e.type === "QUERY_DROPPED")).toMatchObject([
    {
      middlewareId: "moderator",
      descriptorIdHex: id,
      hook: "query.incoming",
      reason: "local policy",
    },
  ]);
  expect(events.find((e) => e.type === "MIDDLEWARE_LOG")).toMatchObject({
    middlewareId: "moderator",
    level: "info",
    fields: { hops: 1 },
    message: "moderated",
  });
  remove();
  remove();
  receive(4);
  expect(calls.at(-1)).toBe("last");
  expect(sent()).toEqual([TYPE.QUERY_HIT, TYPE.QUERY]);
  expect(node.getBlockedIps()).toEqual([]);
});

test("relay and local answers can be disabled independently", () => {
  const { node, receive, sent } = fixture();
  const remove = node.use("query.incoming", (ctx, next) => {
    ctx.preventRelay();
    next();
  });
  const id = receive(1);
  expect(node.router.queryRoutes.has(id)).toBe(false);
  expect(sent()).toEqual([TYPE.QUERY_HIT]);
  remove();
  node.use("query.incoming", (ctx, next) => {
    ctx.preventResponse();
    next();
  });
  expect(node.router.queryRoutes.has(receive(2))).toBe(true);
  expect(sent()).toEqual([TYPE.QUERY_HIT, TYPE.QUERY]);
});

test("timeouts and overload drop queries, signal cancellation and ignore late approval", async () => {
  const { node, events, receive, sent, timers } = fixture({
    timeoutMs: 50,
    maxPending: 1,
  });
  let signal: AbortSignal | undefined;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  node.use("query.incoming", async (ctx, next) => {
    signal = ctx.signal;
    await pending;
    next();
  });
  receive(1);
  receive(1);
  receive(2);
  expect(timers.pending.size).toBe(1);
  timers.advance(50);
  expect(signal?.aborted).toBe(true);
  release();
  await Bun.sleep(0);
  expect(
    events.filter((e) => e.type === "QUERY_DROPPED").map((e) => e.reason),
  ).toEqual(["Too many pending queries", "Query moderation timed out"]);
  expect(node.router.queryRoutes.size).toBe(0);
  expect(sent()).toEqual([]);
  receive(3);
  await Bun.sleep(0);
  expect(sent()).toEqual([TYPE.QUERY_HIT, TYPE.QUERY]);
  expect(timers.pending.size).toBe(0);
});

test("disconnect and disposal cancel pending decisions and subsequent handlers", async () => {
  const { node, source, receive, timers, sent } = fixture();
  const signals: AbortSignal[] = [];
  let continued = 0;
  node.use("query.incoming", async (ctx, next) => {
    signals.push(ctx.signal);
    await Promise.resolve();
    next();
  });
  node.use("query.incoming", (_ctx, next) => {
    continued++;
    next();
  });
  receive(1);
  node.router.dropPeer(source);
  receive(2);
  node.router.dispose();
  await Bun.sleep(0);
  expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  expect(timers.pending.size).toBe(0);
  expect(continued).toBe(0);
  expect(sent()).toHaveLength(0);
});

test("exceptions, missing decisions and repeated next calls fail closed", async () => {
  const { node, events, receive, sent } = fixture();
  node.use("query.incoming", async (ctx, next) => {
    switch (ctx.query.search) {
      case "missing":
        return;
      case "double":
        next();
        next();
        return;
      case "reject":
        throw Error("model unavailable");
      default:
        ctx.drop();
        next();
    }
  });
  ["missing", "double", "reject", "both"].forEach((search, i) =>
    receive(i, search),
  );
  await Bun.sleep(0);
  expect(sent()).toEqual([]);
  expect(
    events
      .filter((e) => e.type === "MIDDLEWARE_ERROR")
      .map((e) => e.message),
  ).toEqual(["next() called twice", "model unavailable"]);
  expect(events.filter((e) => e.type === "QUERY_DROPPED")).toHaveLength(4);
});

test("outgoing policies run before routing and blocked searches do not survive", () => {
  const { node, events, sent } = fixture();
  const remove = node.use("query.outgoing", (ctx) =>
    ctx.drop(ctx.query.search),
  );
  expect(node.sendQuery("blocked")).toBeUndefined();
  expect(node.getSearches()).toEqual([]);
  expect(node.router.queryRoutes.size).toBe(0);
  expect(sent()).toEqual([]);
  expect(events.find((e) => e.type === "QUERY_DROPPED")).toMatchObject({
    hook: "query.outgoing",
    reason: "blocked",
  });
  remove();
  expect(node.sendQuery("allowed")).toBeDefined();
});

test("whole-packet filtering precedes push routes, forwarding and local delivery", () => {
  const { node, events, target, hits, sent } = fixture();
  const id = node.sendQuery("alpha")!.id;
  events.length = 0;
  const remote = "45".repeat(16);
  node.router.queryRoutes.set(remote, {
    peerKey: target.key,
    ts: node.now(),
  });
  node.use("queryHit.incoming", (ctx) => ctx.drop(ctx.destination));
  hits(id);
  hits(remote);
  expect(node.router.pushRoutes.size).toBe(0);
  expect(node.getResults(id)).toEqual([]);
  expect(sent()).toEqual([]);
  expect(
    events
      .filter((e) => e.type === "QUERY_HIT_RECEIVED")
      .map((e) => e.hits),
  ).toEqual([2, 2]);
  expect(
    events
      .filter((e) => e.type === "QUERY_HIT_DROPPED")
      .map((e) => e.reason),
  ).toEqual(["local", "forward"]);
});

test("filtered hits consume no result numbers and rejected results never reach observers", () => {
  const { node, events, hits } = fixture();
  const id = node.sendQuery("alpha")!.id;
  node.use("search.result", (ctx, next) => {
    if (ctx.hit.fileName.endsWith(".scr")) return ctx.drop("extension");
    Object.assign(ctx.hit, { fileName: "changed" });
    next();
  });
  hits(id);
  expect(node.getResults(id)).toMatchObject([
    { fileName: "alpha.txt", resultNo: 1 },
  ]);
  expect(node.getResult(1).fileName).toBe("alpha.txt");
  expect(node.getStatus().results).toBe(1);
  expect(events.filter((e) => e.type === "QUERY_RESULT")).toHaveLength(1);
  expect(
    events.filter((e) => e.type === "SEARCH_RESULT_FILTERED"),
  ).toHaveLength(1);
});

test("typed observers receive isolated events and failures cannot break dispatch", async () => {
  const { node, receive, events, sent } = fixture();
  const searches: string[] = [];
  node.on("QUERY_RECEIVED", (e) => {
    e.search = "mutated";
    throw Error("observer");
  });
  node.on("QUERY_RECEIVED", async () => {
    throw Error("async observer");
  });
  node.on("LISTENER_ERROR", () => {
    throw Error("ignore");
  });
  const off = node.on("QUERY_RECEIVED", (e) => searches.push(e.search));
  receive(1);
  off();
  receive(2);
  await Bun.sleep(0);
  expect(searches).toEqual(["alpha"]);
  expect(events.filter((e) => e.type === "LISTENER_ERROR")).toHaveLength(
    4,
  );
  expect(sent()).toHaveLength(4);
});

test("a running query keeps its original chain when policies change", async () => {
  const { node, receive, sent, events } = fixture();
  const start = node.use("query.incoming", async (_ctx, next) => {
    await Promise.resolve();
    next();
  });
  const end = node.use("query.incoming", (ctx) => ctx.drop("old policy"));
  const first = receive(1);
  start();
  end();
  receive(2);
  await Bun.sleep(0);
  expect(sent()).toEqual([TYPE.QUERY_HIT, TYPE.QUERY]);
  expect(events.filter((e) => e.type === "QUERY_DROPPED")).toMatchObject([
    { descriptorIdHex: first, reason: "old policy" },
  ]);
});

test("async result filters fail closed even if next was called before rejection", async () => {
  const { node, hits, events } = fixture();
  const id = node.sendQuery("alpha")!.id;
  node.use("search.result", async (_ctx, next) => {
    next();
    throw new Error("late failure");
  });
  hits(id);
  await Bun.sleep(0);
  expect(node.getResults(id)).toEqual([]);
  expect(events.filter((e) => e.type === "MIDDLEWARE_ERROR")).toHaveLength(
    2,
  );
});

test("local policy can veto a QRP match but cannot add targets or rewrite a relay", async () => {
  const { node, source, target, receive, events } = fixture();
  node.updateRuntimeConfig({ enableQrp: true });
  const other = makePeer("nonmatching");
  node.connections.peers.set(other.key, other);
  target.role = "leaf";
  for (const peer of [target, other]) {
    const table = new QrpTable(1024);
    table.rebuildFromShares([
      { keywords: [peer === target ? "alpha" : "zeta"] },
    ]);
    Object.assign(node.router.peerState(peer).qrp, table);
  }
  node.use("query.outgoing", (ctx) => ctx.drop("local only"));
  node.use("query.incoming", async (ctx, next) => {
    if (ctx.query.search === "alpha") return ctx.drop("local veto");
    await Promise.resolve();
    Object.assign(ctx.query, { search: "zeta" });
    next();
  });
  receive(1);
  const payload = Buffer.concat([
    encodeQuery("ALPHA"),
    Buffer.from("future-extension"),
  ]);
  node.router.handleDescriptor(
    source,
    makeHeader(TYPE.QUERY, 3, 1, 2),
    payload,
  );
  await Bun.sleep(0);
  const destinations = events.filter(
    (e) => e.type === "PEER_MESSAGE_SENT" && e.payloadType === TYPE.QUERY,
  );
  expect(destinations).toMatchObject([{ peer: { key: target.key } }]);
  if (!(target.socket instanceof MockSocket))
    throw new Error("Expected a mock peer");
  expect(target.socket.writes[0]!.subarray(HEADER_LEN)).toEqual(payload);
  expect(events.filter((e) => e.type === "QUERY_DROPPED")).toMatchObject([
    { reason: "local veto" },
  ]);
});

test("finished handlers cannot change a later asynchronous decision", async () => {
  const { node, receive, sent } = fixture();
  let stale!: () => void;
  node.use("query.incoming", (ctx, next) => {
    stale = ctx.preventRelay;
    ctx.preventResponse();
    return next();
  });
  node.use("query.incoming", async (_ctx, next) => {
    await Promise.resolve();
    stale();
    return next();
  });
  receive(1);
  await Bun.sleep(0);
  expect(sent()).toEqual([TYPE.QUERY]);
});

test("outgoing policy and sent event report the same effective TTL", () => {
  const { node } = fixture();
  const ttls: number[] = [];
  node.use("query.outgoing", (ctx, next) => {
    ttls.push(ctx.ttl);
    next();
  });
  node.on("QUERY_SENT", (event) => ttls.push(event.ttl));
  node.sendQuery("alpha", 99);
  expect(ttls).toEqual([node.config().maxTtl, node.config().maxTtl]);
});

test("invalid JavaScript registrations fail at registration time", () => {
  const { node } = fixture();
  // @ts-expect-error Unsupported hooks should give a useful runtime error.
  expect(() => node.use("query.typo", () => {})).toThrow(
    "Unknown middleware hook",
  );
  // @ts-expect-error JavaScript callers may pass something other than a function.
  expect(() => node.use("query.incoming", null)).toThrow(
    "Expected a function",
  );
  // @ts-expect-error Invalid listeners are caught before dispatch.
  expect(() => node.on("QUERY_SENT", null)).toThrow(
    "Expected an event listener",
  );
});

test("a local executable filter keeps sibling hits and ignores relay traffic", () => {
  const { node, events, hits, target } = fixture();
  const remove = node.use(
    "search.result",
    (ctx, next) => {
      if (/\.exe$/i.test(ctx.hit.fileName)) return ctx.drop("Executable");
      return next();
    },
    { id: "no-exe" },
  );
  const id = node.sendQuery("alpha")!.id;
  hits(id, ["setup.exe", "alpha.txt", "photo.jpg.ExE", "setup.exe.txt"]);
  hits(id, ["another.EXE"]);
  const remote = "46".repeat(16);
  node.router.queryRoutes.set(remote, {
    peerKey: target.key,
    ts: node.now(),
  });
  hits(remote, ["forwarded.exe"]);
  expect(
    events.filter((e) => e.type === "SEARCH_RESULT_FILTERED"),
  ).toHaveLength(3);
  expect(
    node.getResults(id).map((h) => [h.fileName, h.resultNo, h.fileIndex]),
  ).toEqual([
    ["alpha.txt", 1, 2],
    ["setup.exe.txt", 2, 4],
  ]);
  expect(
    events.some(
      (e) =>
        e.type === "PEER_MESSAGE_SENT" && e.descriptorIdHex === remote,
    ),
  ).toBe(true);
  remove();
  hits(id, ["now-visible.exe"]);
  expect(node.getResult(3).fileName).toBe("now-visible.exe");
});

test("relay filtering keeps exact allowed records, extensions, header length and sender", () => {
  const { node, source, target, events } = fixture();
  if (!(target.socket instanceof MockSocket))
    throw Error("Expected a mock peer");
  const hdr = makeHeader(TYPE.QUERY_HIT, 3, 1, 84);
  node.router.queryRoutes.set(hdr.descriptorIdHex, {
    peerKey: target.key,
    ts: node.now(),
  });
  const sender = Buffer.alloc(16, 15);
  const allowed = makeShare(13, "/synthetic/keep.txt", "keep.txt");
  const removed = makeShare(18, "/synthetic/test.exe", "test.exe");
  const packet = (files: (typeof allowed)[]) =>
    encodeQueryHit(6346, "127.0.0.1", 42, files, sender, {
      vendorCode: "TEST",
      push: true,
      ggepHashes: true,
      privateGgepItems: [{ id: "FUTURE", data: Buffer.from([1, 0, 2]) }],
    });
  node.use("queryHit.relayResult", (ctx, next) => {
    if (/\.exe$/i.test(ctx.hit.fileName)) return ctx.drop("Executable");
    return next();
  });
  node.router.handleDescriptor(source, hdr, packet([removed]));
  expect(target.socket.writes).toHaveLength(0);
  expect(node.router.pushRoutes.size).toBe(0);
  const original = packet([removed, allowed, removed]);
  node.router.handleDescriptor(source, hdr, original);
  const frame = target.socket.writes[0]!;
  expect(parseHeader(frame)).toMatchObject({
    payloadType: TYPE.QUERY_HIT,
    descriptorIdHex: hdr.descriptorIdHex,
    payloadLength: frame.length - HEADER_LEN,
  });
  expect(frame.subarray(HEADER_LEN)).toEqual(packet([allowed]));
  expect(parseQueryHit(original).hits).toBe(3);
  expect(node.router.pushRoutes.get(sender.toString("hex"))?.peerKey).toBe(
    source.key,
  );
  expect(
    events.filter((e) => e.type === "RELAY_RESULT_FILTERED"),
  ).toHaveLength(3);
  const local = node.sendQuery("download")!;
  node.router.handleDescriptor(
    source,
    parseHeader(
      buildHeader(
        Buffer.from(local.id, "hex"),
        TYPE.QUERY_HIT,
        3,
        1,
        original,
      ),
    ),
    original,
  );
  expect(node.getResults(local.id)).toHaveLength(3);
});

test("share filters exclude files before indexing and hashing, without deleting them", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(dir + "/config.json");
    const folder = node.config().downloadsDir;
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(folder + "/secret.EXE", "abc");
    await fs.writeFile(folder + "/public.txt", "xyz");
    const remove = node.use("share.index", async (ctx, next) => {
      await fs.stat(folder + "/" + ctx.file.rel);
      if (/\.exe$/i.test(ctx.file.name)) return ctx.drop("Private");
      next();
    });
    try {
      await node.refreshShares();
      await node.shareLibrary.shareHashTask;
      expect(node.getShares().map((s) => s.name)).toEqual(["public.txt"]);
      expect(node.router.qrpTable.matchesQuery("secret")).toBe(false);
      expect(node.router.qrpTable.matchesQuery("public")).toBe(true);
      expect(await fs.readFile(folder + "/secret.EXE", "utf8")).toBe(
        "abc",
      );
      remove();
      await node.refreshShares();
      await node.shareLibrary.shareHashTask;
      expect(node.getShares()).toHaveLength(2);
    } finally {
      await node.stop();
    }
  });
});

test("outgoing decisions finish in order before transmission or cleanup", async () => {
  const { node, events, sent, timers } = fixture();
  const gate = Promise.withResolvers<void>();
  const steps: string[] = [];
  node.use("query.outgoing", async (ctx, next) => {
    next();
    await gate.promise;
    if (ctx.query.search === "blocked") return ctx.drop("private");
    steps.push("saved");
  });
  node.use("query.outgoing", async (_ctx, next) => {
    await Promise.resolve();
    steps.push("allowed");
    next();
  });
  const blocked = node.sendQueryAsync("blocked");
  const allowed = node.sendQueryAsync("allowed");
  expect(sent()).toEqual([]);
  expect(steps).toEqual([]);
  expect(node.router.queryRoutes.size).toBe(0);
  gate.resolve();
  expect(await blocked).toBeUndefined();
  const search = await allowed;
  expect(search?.search).toBe("allowed");
  expect(node.getSearches()).toEqual([search!]);
  expect(steps).toEqual(["saved", "allowed"]);
  expect(events.filter((e) => e.type === "QUERY_SENT")).toHaveLength(1);
  expect(timers.pending.size).toBe(0);
});

test("sync calls and cleared searches cannot transmit after async approval", async () => {
  const { node, sent, timers } = fixture();
  const gate = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  node.use("query.outgoing", async (ctx, next) => {
    signals.push(ctx.signal);
    await gate.promise;
    next();
  });
  expect(() => node.sendQuery("sync")).toThrow("sendQueryAsync");
  expect(node.getSearches()).toEqual([]);
  const search = node.sendQueryAsync("cleared");
  node.clearResults();
  expect(await search).toBeUndefined();
  gate.resolve();
  await Bun.sleep(0);
  expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  expect(node.router.queryRoutes.size).toBe(0);
  expect(sent()).toEqual([]);
  expect(timers.pending.size).toBe(0);
});

test("async packet and result policies keep allowed siblings in order", async () => {
  const { node, hits, events } = fixture();
  const id = node.sendQuery("alpha")!.id;
  const gate = Promise.withResolvers<void>();
  node.use("queryHit.incoming", async (_ctx, next) => {
    await gate.promise;
    next();
  });
  const inspected: string[] = [];
  node.use("search.result", async (ctx, next) => {
    await Promise.resolve();
    inspected.push(ctx.hit.fileName);
    if (ctx.hit.fileName.endsWith(".exe")) return ctx.drop();
    next();
  });
  hits(id, ["a.txt", "b.exe", "c.txt"]);
  expect(node.router.pushRoutes.size).toBe(0);
  expect(inspected).toEqual([]);
  gate.resolve();
  await Bun.sleep(0);
  expect(inspected).toEqual(["a.txt", "b.exe", "c.txt"]);
  expect(node.getResults(id).map((h) => [h.fileName, h.resultNo])).toEqual(
    [
      ["a.txt", 1],
      ["c.txt", 2],
    ],
  );
  expect(events.filter((e) => e.type === "QUERY_RESULT")).toHaveLength(2);
});

test("async relays preserve approved records and discard stale routes", async () => {
  const { node, hits, target } = fixture();
  if (!(target.socket instanceof MockSocket))
    throw Error("Expected a mock peer");
  const id = "44".repeat(16);
  const stale = "45".repeat(16);
  for (const key of [id, stale])
    node.router.queryRoutes.set(key, {
      peerKey: target.key,
      ts: node.now(),
    });
  const gate = Promise.withResolvers<void>();
  node.use("queryHit.relayResult", async (ctx, next) => {
    await gate.promise;
    if (ctx.hit.fileName.endsWith(".exe")) return ctx.drop();
    next();
  });
  hits(id, ["bad.exe", "good.txt"]);
  hits(stale, ["other.txt"]);
  node.router.queryRoutes.delete(stale);
  expect(target.socket.writes).toHaveLength(0);
  gate.resolve();
  await Bun.sleep(0);
  expect(target.socket.writes).toHaveLength(1);
  const packet = parseQueryHit(
    target.socket.writes[0]!.subarray(HEADER_LEN),
  );
  expect(packet.results.map((r) => r.fileName)).toEqual(["good.txt"]);
});

test("timed out packets and cleared result sets ignore late approvals", async () => {
  const { node, events, hits, timers } = fixture();
  const id = node.sendQuery("alpha")!.id;
  const gate = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const remove = node.use("queryHit.incoming", async (ctx, next) => {
    signals.push(ctx.signal);
    await gate.promise;
    next();
  });
  hits(id);
  timers.advance(5000);
  remove();
  node.use("search.result", async (ctx, next) => {
    signals.push(ctx.signal);
    await gate.promise;
    next();
  });
  hits(id, ["later.txt"]);
  node.clearResults(id);
  gate.resolve();
  await Bun.sleep(0);
  expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  expect(timers.pending.size).toBe(0);
  expect(events.filter((e) => e.type === "QUERY_RESULT")).toHaveLength(0);
  expect(
    events.filter((e) => e.type === "QUERY_HIT_DROPPED"),
  ).toMatchObject([{ reason: "Middleware timed out" }]);
});
