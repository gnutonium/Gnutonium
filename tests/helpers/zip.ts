import { crc32, deflateRawSync } from "node:zlib";

function zip64Footer(
  count: number,
  size: number,
  offset: number,
): Buffer[] {
  const end = Buffer.alloc(56);
  end.writeUInt32LE(0x06064b50);
  end.writeBigUInt64LE(44n, 4);
  end.writeUInt16LE(45, 12);
  end.writeUInt16LE(45, 14);
  end.writeBigUInt64LE(BigInt(count), 24);
  end.writeBigUInt64LE(BigInt(count), 32);
  end.writeBigUInt64LE(BigInt(size), 40);
  end.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(offset + size), 8);
  locator.writeUInt32LE(1, 16);
  return [end, locator];
}

function zipEntry(path: string | Buffer, offset: number) {
  const name = Buffer.from(path);
  const directory = name.at(-1) === 0x2f;
  const contents = Buffer.from(directory ? "" : "hiddenpayload");
  const data = directory ? contents : deflateRawSync(contents);
  const flags = typeof path === "string" ? 0x0800 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(directory ? 0 : 8, 8);
  local.writeUInt32LE(crc32(contents), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(contents.length, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 28);
  central.writeUInt32LE(directory ? 0x10 : 0, 38);
  central.writeUInt32LE(offset, 42);
  return { local, central, data, name };
}

/** Build a ZIP fixture with empty directory entries and deflated file entries. */
export function zipFixture(
  paths: (string | Buffer)[],
  zip64 = false,
): Buffer {
  const localEntries: Buffer[] = [];
  const directoryEntries: Buffer[] = [];
  let offset = 0;
  for (const path of paths) {
    const { central, data, local, name } = zipEntry(path, offset);
    localEntries.push(local, name, data);
    directoryEntries.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(directoryEntries);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(zip64 ? 0xffff : paths.length, 8);
  footer.writeUInt16LE(zip64 ? 0xffff : paths.length, 10);
  footer.writeUInt32LE(zip64 ? 0xffffffff : central.length, 12);
  footer.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  const comment = Buffer.from("fixture comment");
  footer.writeUInt16LE(comment.length, 20);
  return Buffer.concat([
    ...localEntries,
    central,
    ...(zip64 ? zip64Footer(paths.length, central.length, offset) : []),
    footer,
    comment,
  ]);
}
