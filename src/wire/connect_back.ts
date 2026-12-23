// Gnutella vendor messages use a four-byte vendor followed by two
// little-endian uint16 fields (selector and version).
const TCP_CONNECT_BACK = Buffer.from("4245415207000100", "hex"); // BEAR/7v1
const MESSAGES_SUPPORTED = Buffer.alloc(8);

/** Advertise the one vendor message we currently handle. */
export function supportedMessages(): Buffer {
  return Buffer.concat([
    MESSAGES_SUPPORTED,
    Buffer.from([1, 0]),
    TCP_CONNECT_BACK,
  ]);
}

/** Check a complete Messages Supported vector for TCP Connect Back. */
export function supportsConnectBack(payload: Buffer): boolean {
  if (
    payload.length < 10 ||
    !payload.subarray(0, 8).equals(MESSAGES_SUPPORTED)
  )
    return false;
  const count = payload.readUInt16LE(8);
  if (payload.length !== 10 + count * 8) return false;
  for (let offset = 10; offset < payload.length; offset += 8) {
    if (payload.subarray(offset, offset + 8).equals(TCP_CONNECT_BACK))
      return true;
  }
  return false;
}

/** Ask the directly connected peer to test our externally advertised port. */
export function connectBackRequest(port: number): Buffer {
  const payload = Buffer.alloc(10);
  TCP_CONNECT_BACK.copy(payload);
  payload.writeUInt16LE(port, 8);
  return payload;
}

/** Read only an exact BEAR/7v1 request. */
export function connectBackPort(payload: Buffer): number | undefined {
  if (
    payload.length !== 10 ||
    !payload.subarray(0, 8).equals(TCP_CONNECT_BACK)
  )
    return;
  return payload.readUInt16LE(8) || undefined;
}
