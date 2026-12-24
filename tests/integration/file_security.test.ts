import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { HEADER_LEN, TYPE } from "../../src/const";
import { encodeQuery, parseQueryHit } from "../../src/protocol";
import type { SearchHit } from "../../src/types";
import {
  makeHeader,
  makeNode,
  makePeer,
  MockSocket,
  withTempDir,
} from "../helpers/protocol";

async function withServer(
  accept: (socket: net.Socket) => void,
  run: (port: number) => Promise<void>,
): Promise<void> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    accept(socket);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    await run((server.address() as net.AddressInfo).port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function request(port: number, target: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const client = net.createConnection({ host: "127.0.0.1", port });
    let response = "";
    client.setTimeout(2000, () =>
      client.destroy(new Error("request timeout")),
    );
    client.on("error", reject);
    client.on("connect", () =>
      client.write(`GET ${target} HTTP/1.1\r\nConnection: close\r\n\r\n`),
    );
    client.on("data", (chunk) => {
      response += chunk.toString();
    });
    client.on("close", () => resolve(response));
  });
}

test("a sharing allowlist revokes catalog lookups and hides private files from queries and browsing", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(path.join(dir, "config.json"), {
      runtimeConfig: { serveUriRes: true },
    });
    const root = node.config().downloadsDir;
    const client = makeNode(path.join(dir, "reader", "config.json"));
    try {
      for (const folder of ["Public", "Work"])
        await fs.mkdir(path.join(root, folder), { recursive: true });
      await fs.writeFile(
        path.join(root, "Public", "reference.pdf"),
        "PUBLIC",
      );
      const privatePath = path.join(root, "Work", "finances.pdf");
      await fs.writeFile(privatePath, "PRIVATE");
      await node.refreshShares();
      await node.shareLibrary.shareHashTask;
      const old = node
        .getShares()
        .find((file) => file.name === "finances.pdf")!;
      expect(old.sha1Urn).toBeDefined();
      const oldUrls = [
        `/get/${old.index}/finances.pdf`,
        `/uri-res/N2R?${old.sha1Urn}`,
      ];
      await withServer(
        (socket) => node.connections.handleProbe(socket),
        async (port) => {
          for (const url of oldUrls)
            expect(await request(port, url)).toContain("PRIVATE");

          node.use(
            "share.index",
            async (ctx, next) => {
              await Bun.sleep(1);
              if (!ctx.file.rel.startsWith("Public/"))
                return ctx.drop("Outside public folder");
              return next();
            },
            { id: "public-only" },
          );
          await node.refreshShares();
          await node.shareLibrary.shareHashTask;
          for (const url of oldUrls)
            expect(await request(port, url)).toContain("404 Not Found");

          client.use("queryHit.incoming", async (ctx, next) => {
            await Bun.sleep(1);
            if (ctx.destination === "browse") next();
          });
          const listing = await client.browsePeer(`127.0.0.1:${port}`);
          expect(
            client.getResults(listing.id).map((hit) => hit.fileName),
          ).toEqual(["reference.pdf"]);
          const peer = makePeer();
          if (!(peer.socket instanceof MockSocket))
            throw Error("Expected a mock peer");
          node.router.handleDescriptor(
            peer,
            makeHeader(TYPE.QUERY, 1, 0, 1),
            encodeQuery("pdf"),
          );
          node.router.handleDescriptor(
            peer,
            makeHeader(TYPE.QUERY, 1, 0, 2),
            encodeQuery("", { urns: [old.sha1Urn!] }),
          );
          expect(peer.socket.writes).toHaveLength(1);
          const reply = parseQueryHit(
            peer.socket.writes[0]!.subarray(HEADER_LEN),
          );
          expect(reply.results.map((file) => file.fileName)).toEqual([
            "reference.pdf",
          ]);
          const publicUrl = `/get/${reply.results[0]!.fileIndex}/reference.pdf`;
          expect(await request(port, publicUrl)).toContain("PUBLIC");
          expect(await fs.readFile(privatePath, "utf8")).toBe("PRIVATE");
        },
      );
    } finally {
      await Promise.all([node.stop(), client.stop()]);
    }
  });
});

test("HTTP traversal stays in the catalog and stale symlinks cannot disclose files", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(path.join(dir, "config.json"));
    const root = node.config().downloadsDir;
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, "public.txt");
    const secret = path.join(dir, "secret.txt");
    await fs.writeFile(file, "PUBLIC");
    await fs.writeFile(secret, "PRIVATE SECRET");
    await node.refreshShares();
    await node.shareLibrary.shareHashTask;
    const share = node.getShares()[0]!;
    try {
      await withServer(
        (socket) => node.connections.handleProbe(socket),
        async (port) => {
          for (const name of [
            "../../secret.txt",
            "%2e%2e%2fsecret.txt",
            "..\\secret.txt",
          ]) {
            const response = await request(
              port,
              `/get/${share.index}/${name}`,
            );
            expect(response).toContain("PUBLIC");
            expect(response).not.toContain("PRIVATE SECRET");
          }
          await fs.unlink(file);
          await fs.symlink(secret, file);
          for (const target of [
            `/get/${share.index}/public.txt`,
            `/uri-res/N2R?${share.sha1Urn}`,
          ]) {
            expect(await request(port, target)).not.toContain(
              "PRIVATE SECRET",
            );
          }
          expect(await request(port, "/uri-res/N2R?%zz")).not.toContain(
            "PRIVATE SECRET",
          );
        },
      );
    } finally {
      await node.stop();
    }
  });
});

test("malicious HTTP responses cannot overwrite linked destinations or buffer unlimited headers", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(path.join(dir, "config.json"));
    const secret = path.join(dir, "secret");
    const dest = path.join(dir, "download");
    await fs.writeFile(secret, "PRIVATE");
    await fs.symlink(secret, dest);
    let oversized = false;
    try {
      await withServer(
        (socket) =>
          socket.once("data", () => {
            socket.write(
              oversized
                ? `HTTP/1.1 200 OK\r\nX-Padding: ${"x".repeat(65536)}`
                : "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nEVIL",
            );
          }),
        async (port) => {
          const hit: SearchHit = {
            resultNo: 1,
            queryIdHex: "aa".repeat(16),
            queryHops: 1,
            localReferral: true,
            remoteHost: "127.0.0.1",
            remotePort: port,
            speedKBps: 1,
            fileIndex: 1,
            fileName: "../../secret",
            fileSize: 4,
            serventIdHex: "bb".repeat(16),
            viaPeerKey: "local",
          };
          await expect(
            node.transfers.directDownload(hit, dest),
          ).rejects.toThrow("regular");
          expect(await fs.readFile(secret, "utf8")).toBe("PRIVATE");
          oversized = true;
          const fresh = path.join(dir, "fresh");
          await expect(
            node.transfers.directDownload(hit, fresh),
          ).rejects.toThrow("headers too large");
          expect(await fs.exists(fresh)).toBe(false);
          const job = await node.downloadManager.queue(hit);
          expect(path.dirname(job.destPath)).toBe(
            rootPath(node.config().downloadsDir),
          );
          expect(path.dirname(job.incompletePath)).toBe(
            node.config().incompleteDownloadsDir,
          );
        },
      );
    } finally {
      await node.stop();
    }
  });
});

function rootPath(value: string): string {
  return path.resolve(value);
}

test.each([
  ["200 OK", "Content-Length: 5", "size changed"],
  [
    "206 Partial Content",
    "Content-Length: 2\r\nContent-Range: bytes 3-4/5",
    "size changed",
  ],
  [
    "206 Partial Content",
    "Content-Length: 2\r\nContent-Range: bytes 3-4/*",
    "exceeds expected size",
  ],
])(
  "invalid %s lengths preserve the partial file before body data arrives: %s",
  async (status, headers, error) => {
    await withTempDir(async (dir) => {
      const node = makeNode(path.join(dir, "config.json"));
      const dest = path.join(dir, "partial");
      await fs.writeFile(dest, "abc");
      try {
        await withServer(
          (socket) =>
            socket.once("data", () =>
              socket.end(`HTTP/1.1 ${status}\r\n${headers}\r\n\r\n`),
            ),
          async (port) => {
            await expect(
              node.transfers.directDownloadViaRequest(
                "127.0.0.1",
                port,
                "GET /file HTTP/1.1\r\nRange: bytes=3-\r\n\r\n",
                dest,
                3,
                { expectedSize: 4 },
              ),
            ).rejects.toThrow(error);
            expect(await fs.readFile(dest, "utf8")).toBe("abc");
          },
        );
      } finally {
        await node.stop();
      }
    });
  },
);

test("a zero-byte hit cannot authorize a larger download", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(path.join(dir, "config.json"));
    const dest = path.join(dir, "empty");
    try {
      await withServer(
        (socket) =>
          socket.once("data", () =>
            socket.end("HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc"),
          ),
        async (port) => {
          await expect(
            node.transfers.directDownload(
              {
                resultNo: 1,
                queryIdHex: "aa".repeat(16),
                queryHops: 0,
                localReferral: true,
                remoteHost: "127.0.0.1",
                remotePort: port,
                speedKBps: 1,
                fileIndex: 1,
                fileName: "empty",
                fileSize: 0,
                serventIdHex: "bb".repeat(16),
                viaPeerKey: "local",
              },
              dest,
            ),
          ).rejects.toThrow("expected 0 bytes");
          expect(await fs.exists(dest)).toBe(false);
        },
      );
    } finally {
      await node.stop();
    }
  });
});

test("saving private state leaves pre-existing temporary links untouched", async () => {
  await withTempDir(async (dir) => {
    const config = path.join(dir, "config.json");
    const secret = path.join(dir, "secret");
    await fs.writeFile(secret, "private");
    const files = [
      config,
      path.join(dir, "downloads.json"),
      path.join(dir, "share-index.json"),
    ];
    for (const file of files) await fs.symlink(secret, file + ".tmp");
    await makeNode(config).save();
    expect(await fs.readFile(secret, "utf8")).toBe("private");
    for (const file of files) {
      expect((await fs.lstat(file)).isFile()).toBe(true);
      if (process.platform !== "win32")
        expect((await fs.stat(file)).mode & 0o077).toBe(0);
    }
  });
});
