import { expect, test } from "bun:test";
import type net from "node:net";
import { AutoMode } from "../../../src/connections/auto_mode";
import { TcpReachability } from "../../../src/connections/connect_back";
import { buildHeader } from "../../../src/wire/codec";
import {
  connectBackPort,
  connectBackRequest,
  supportedMessages,
  supportsConnectBack,
} from "../../../src/wire/connect_back";
import { makeNode, makePeer, MockSocket } from "../../helpers/protocol";

const minute = 60_000;
const helpers = ["44.0.0.2", "44.0.0.3"];

test("GTK BEAR/7v1 uses little-endian fields and a counted Messages Supported vector", () => {
  const request = Buffer.from("4245415207000100ca18", "hex");
  expect(connectBackRequest(6346)).toEqual(request);
  expect(connectBackPort(request)).toBe(6346);
  expect(connectBackPort(request.subarray(0, 9))).toBeUndefined();
  expect(connectBackPort(connectBackRequest(0))).toBeUndefined();
  request[6] = 2;
  expect(connectBackPort(request)).toBeUndefined();
  expect(supportedMessages().toString("hex")).toBe(
    "000000000000000001004245415207000100",
  );
  const vector = Buffer.from(
    "0000000000000000020047544b47070002004245415207000100",
    "hex",
  );
  expect(supportsConnectBack(vector)).toBe(true);
  expect(supportsConnectBack(vector.subarray(0, 17))).toBe(false);
  vector[8] = 1;
  expect(supportsConnectBack(vector)).toBe(false);
});

test("only public ingress or a timely callback for the pending endpoint verifies TCP", () => {
  const tcp = new TcpReachability();
  tcp.sync("first");
  for (const ip of ["127.0.0.1", "10.0.1.3", "192.168.0.1", "100.64.1.1"])
    expect(tcp.inbound(ip, 0)).toBe(false);
  expect(tcp.inbound(helpers[0], 0, true)).toBe(false);
  expect(tcp.request(helpers, 0)).toBe(helpers[0]);
  expect(tcp.status(0)).toBe("checking");
  expect(tcp.inbound(helpers[1], 1, true)).toBe(false);
  expect(tcp.inbound(helpers[0], minute, true)).toBe(false);
  expect(tcp.request(helpers, minute)).toBeUndefined();
  expect(tcp.request(helpers, 2 * minute)).toBe(helpers[1]);
  tcp.sync("second");
  expect(tcp.inbound(helpers[1], 2 * minute + 1, true)).toBe(false);
  expect(tcp.status(2 * minute + 1)).toBe("unknown");
  expect(tcp.inbound(helpers[1], 3 * minute)).toBe(true);
  expect(tcp.status(4 * minute)).toBe("verified");
  expect(tcp.status(64 * minute)).toBe("unknown");
});

test("three missed renewals revoke evidence and a fresh callback restores it", () => {
  const tcp = new TcpReachability();
  tcp.inbound(helpers[1], 0);
  for (const t of [10, 12, 14]) {
    expect(tcp.request(helpers, t * minute)).toBeDefined();
    tcp.request(helpers, (t + 1) * minute);
    expect(tcp.status((t + 1) * minute)).toBe(
      t === 14 ? "unknown" : "verified",
    );
  }
  const ip = tcp.request(helpers, 16 * minute);
  expect(tcp.inbound(ip!, 16 * minute + 1, true)).toBe(true);
  expect(tcp.status(17 * minute)).toBe("verified");
});

function qualified(): Parameters<AutoMode["select"]>[0] {
  return {
    config: {
      mode: "auto",
      nodeMode: "leaf",
      maxUltrapeerConnections: 3,
      maxLeafConnections: 100,
    },
    now: 15 * minute,
    uptime: 15 * minute,
    host: "44.0.0.1",
    reachability: "verified",
    stablePeers: 2,
    availableMemory: 512 * 1024 * 1024,
  };
}
test("auto promotes only with capacity, two stable peers, uptime and public reachability", () => {
  const policy = new AutoMode();
  const input = qualified();
  for (const change of [
    { uptime: 15 * minute - 1 },
    { stablePeers: 1 },
    { host: "192.168.0.1" },
    { availableMemory: 0 },
  ])
    expect(policy.select({ ...input, ...change })).toBe("leaf");
  expect(policy.select({ ...input, reachability: "checking" })).toBe(
    "leaf",
  );
  expect(
    policy.select({
      ...input,
      config: { ...input.config, maxUltrapeerConnections: 1 },
    }),
  ).toBe("leaf");
  expect(policy.select(input)).toBe("ultrapeer");
  input.config.mode = "leaf";
  expect(policy.select(input)).toBe("leaf");
  input.config.mode = "ultra";
  input.config.nodeMode = "ultrapeer";
  expect(policy.select({ ...input, reachability: "unknown" })).toBe(
    "ultrapeer",
  );
});
test("automatic ultrapeers survive a temporary memory dip and cool down after demotion", () => {
  const policy = new AutoMode();
  const input = qualified();
  input.config.nodeMode = "ultrapeer";
  input.stablePeers = 0;
  input.availableMemory = 0;
  expect(policy.select(input)).toBe("ultrapeer");
  input.now += minute;
  expect(policy.select(input)).toBe("leaf");
  const recovered = qualified();
  recovered.now = input.now + 29 * minute;
  expect(policy.select(recovered)).toBe("leaf");
  recovered.now += minute;
  expect(policy.select(recovered)).toBe("ultrapeer");
});

test("answers direct requests only on the public socket IP and known port, once per minute", () => {
  const targets: net.NetConnectOpts[] = [];
  let now = 0;
  const node = makeNode("/tmp/config.json", {
    runtimeConfig: {
      advertisedHost: "44.0.0.1",
      blockedIps: ["44.0.0.5"],
    },
    collaborators: {
      clock: { now: () => now },
      netFactory: {
        createConnection: (opts) => {
          targets.push(opts);
          throw new Error("no network");
        },
      },
    },
  });
  const peer = makePeer();
  const send = (host: string, port: number, ttl = 1, hops = 0) => {
    peer.socket = new MockSocket(host, 6346) as unknown as net.Socket;
    peer.buf = buildHeader(
      Buffer.alloc(16),
      0x31,
      ttl,
      hops,
      connectBackRequest(port),
    );
    node.connections.consumePeerBuffer(peer);
  };
  const ip = helpers[0];
  send(ip, 6346);
  peer.capabilities.listenIp = { host: "44.0.0.6", port: 80 };
  send(ip, 80);
  peer.capabilities.listenIp.port = 6346;
  for (const host of ["127.0.0.1", "44.0.0.1", "44.0.0.5", "192.168.0.1"])
    send(host, 6346);
  send(ip, 6346, 1, 1);
  send(ip, 6346, 2);
  send(ip, 6347);
  expect(targets).toHaveLength(0);
  send(ip, 6346);
  send(ip, 6346);
  expect(targets).toEqual([{ host: ip, port: 6346 }]);
  now += minute;
  peer.outbound = true;
  peer.capabilities.listenIp = undefined;
  send(ip, 6347);
  send(ip, 6346);
  expect(targets).toHaveLength(2);
});
