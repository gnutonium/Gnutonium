import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { loadDoc } from "../../src/protocol";
import { makeNode, withTempDir } from "../helpers/protocol";
import { TestServent } from "../helpers/servent";

async function until(check: () => boolean) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    if (Date.now() >= deadline)
      throw new Error("timed out waiting for peer state");
    await Bun.sleep(10);
  }
}

// All traffic goes through real loopback sockets. The injected network factory
// models the public source addresses a listener would see across a NAT.
function observed(socket: net.Socket, ip: string): net.Socket {
  Object.defineProperty(socket, "remoteAddress", { value: ip });
  return socket;
}

test("auto tests TCP on a new socket, renews peer roles, and forgets evidence after an endpoint change", async () => {
  await withTempDir(async (dir) => {
    let now = 1_700_000_000_000;
    const file = path.join(dir, "node.json");
    const local = "44.0.0.1";
    const remote = ["44.0.0.2", "44.0.0.3"];
    const ports = new Map<string, number>();
    const callbacks: string[] = [];
    function create(name: string, host: string) {
      const client = host === local;
      return makeNode(path.join(dir, name + ".json"), {
        runtimeConfig: {
          dataDir: path.join(dir, name),
          listenHost: "127.0.0.1",
          listenPort: 0,
          advertisedHost: host,
          mode: client ? "auto" : "ultra",
          enableTls: false,
          enableCompression: true,
          enableBye: false,
        },
        collaborators: {
          clock: { now: () => now },
          netFactory: {
            createConnection(options) {
              if (
                !("port" in options) ||
                !options.host ||
                ports.get(options.host) !== options.port
              )
                throw new Error("unexpected target");
              if (!client) callbacks.push(host);
              return observed(
                net.createConnection({
                  host: "127.0.0.1",
                  port: options.port,
                }),
                options.host,
              );
            },
            createServer(listener) {
              return net.createServer((socket) =>
                listener(
                  observed(socket, client ? callbacks.at(-1)! : local),
                ),
              );
            },
          },
          bootstrapClient: {
            connectBootstrapPeers: async (opts) => {
              if (client)
                for (const ip of remote)
                  await opts.connectPeer(ip, ports.get(ip)!, 1000);
              return {
                attemptedPeers: [],
                fetchedFromCaches: false,
                addedPeers: [],
                queriedCaches: [],
                errors: [],
              };
            },
          },
        },
      });
    }
    const node = create("node", local);
    const helpers = remote.map((ip, i) => create("helper" + i, ip));
    const nodes = [node, ...helpers];
    try {
      for (const n of nodes) {
        await n.connections.startServer();
        const port = (n.connections.server!.address() as net.AddressInfo)
          .port;
        ports.set(n.config().advertisedHost!, port);
        n.updateRuntimeConfig({ listenPort: port });
      }
      await node.discovery.connectKnownPeers();
      await until(() =>
        helpers.every((h) => h.getPeers()[0]?.role === "leaf"),
      );
      expect(node.getNetworkStatus().reachability).toBe("unknown");
      await until(() => {
        node.maintainRole();
        return node.getNetworkStatus().reachability === "verified";
      });
      expect(callbacks).toHaveLength(1);
      expect(node.getPeers()).toHaveLength(2);
      expect(node.config().nodeMode).toBe("leaf");
      now += 15 * 60_000;
      node.maintainRole();
      expect(node.config()).toMatchObject({
        mode: "auto",
        nodeMode: "ultrapeer",
        maxConnections: 140,
      });
      expect(node.connections.shouldRelayQueries()).toBe(true);
      await until(() =>
        helpers.every((h) => h.getPeers()[0]?.role === "ultrapeer"),
      );
      await node.save();
      const saved = JSON.parse(await fs.readFile(file, "utf8")).config;
      expect(saved.mode).toBe("auto");
      expect(saved).not.toHaveProperty("max_ultrapeer_connections");
      expect(
        new TestServent(file, await loadDoc(file)).config().nodeMode,
      ).toBe("leaf");
      node.updateRuntimeConfig({ advertisedHost: "44.0.0.4" });
      node.maintainRole();
      expect(node.getNetworkStatus()).toMatchObject({
        role: "leaf",
        reason: expect.stringContaining("cooldown"),
      });
      expect(node.connections.shouldRelayQueries()).toBe(false);
      expect(node.config().maxConnections).toBe(3);
      await until(() =>
        helpers.every((h) => h.getPeers()[0]?.role === "leaf"),
      );
    } finally {
      await Promise.all(nodes.map((n) => n.stop()));
    }
  });
}, 10000);
