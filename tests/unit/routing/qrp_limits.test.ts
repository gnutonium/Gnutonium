import { expect, test } from "bun:test";
import path from "node:path";
import { validateRemoteQrpReset } from "../../../src/routing/qrp";
import { makeNode, makePeer, withTempDir } from "../../helpers/protocol";

test("checks the unpacked QRP allocation before accepting a reset", () => {
  expect(
    validateRemoteQrpReset({ tableLength: 2 ** 24, infinity: 7 }),
  ).toBeUndefined();
  expect(
    validateRemoteQrpReset({ tableLength: 2 ** 31, infinity: 7 }),
  ).toContain("Invalid QRP table length");
});

test("limits the sum of compressed fragments and releases rejected data", async () => {
  await withTempDir(async (dir) => {
    const node = makeNode(path.join(dir, "config.json"));
    const peer = makePeer();
    const state = node.router.peerState(peer).qrp;
    node.router.onRouteTableUpdate(peer, Buffer.from([0, 8, 0, 0, 0, 7]));
    const part = (seq: number) =>
      Buffer.concat([Buffer.from([1, seq, 3, 1, 1]), Buffer.alloc(40000)]);
    node.router.onRouteTableUpdate(peer, part(1));
    expect(state.parts.size).toBe(1);
    node.router.onRouteTableUpdate(peer, part(2));
    expect(peer.closingAfterBye).toBe(true);
    expect(state.parts.size).toBe(0);
    expect(state.table).toBeNull();
    await node.stop();
  });
});
