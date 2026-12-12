import type { PeerConnection as Peer } from "../connections/types";
import { errMsg } from "../shared";
import { parseRouteTableUpdate } from "../wire/codec";
import {
  initialRemoteQrpState,
  QrpTable,
  validateRemoteQrpPatchSequence,
  validateRemoteQrpReset,
  type RemoteQrpState,
} from "./qrp";
import { sendPublishedQrpToMeshPeers } from "./queries";
import type { MessageRouter } from "./router";

function rejectQrpUpdate(
  router: MessageRouter,
  peer: Peer,
  reason: string,
): void {
  router.peerState(peer).qrp.parts.clear();
  if (peer.capabilities.supportsBye) router.sendBye(peer, 413, reason);
  else peer.socket.end();
}

function patchFits(
  state: RemoteQrpState,
  bits: number,
  bytes: number,
): boolean {
  // Allow zlib overhead and padding, but bound the entire sequence before copying.
  const limit = Math.ceil((state.tableSize * bits) / 8) + 64 * 1024;
  for (const part of state.parts.values()) bytes += part.length;
  return bytes <= limit;
}

function applyUpdate(
  state: RemoteQrpState,
  msg: ReturnType<typeof parseRouteTableUpdate>,
): string | undefined {
  if (msg.variant === "reset") {
    const rejection = validateRemoteQrpReset(msg);
    if (rejection) return rejection;
    Object.assign(state, initialRemoteQrpState(), {
      resetSeen: true,
      tableSize: msg.tableLength,
      infinity: msg.infinity,
    });
    return;
  }
  const rejection = validateRemoteQrpPatchSequence(state, msg);
  if (rejection) return rejection;
  if (!patchFits(state, msg.entryBits, msg.data.length))
    return "QRP patch too large";
  state.seqSize = msg.seqSize;
  state.compressor = msg.compressor;
  state.entryBits = msg.entryBits;
  state.parts.set(msg.seqNo, Buffer.from(msg.data));
  return QrpTable.applyPatch(state);
}

/** Validate and apply a peer's QRP reset or patch. */
export function onRouteTableUpdate(
  router: MessageRouter,
  peer: Peer,
  payload: Buffer,
): void {
  const state = router.peerState(peer).qrp;
  let rejection: string | undefined;
  try {
    rejection = applyUpdate(state, parseRouteTableUpdate(payload));
  } catch (error) {
    rejection = errMsg(error);
  }
  if (rejection) {
    rejectQrpUpdate(router, peer, rejection);
    return;
  }
  // During an incremental update the previous table is still present.
  if (!state.seqSize && state.table && peer.role === "leaf")
    sendPublishedQrpToMeshPeers(router);
}
