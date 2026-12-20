import type { FileHandle } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { openSharedFile } from "../transfers/file_access";
import type { ShareCatalogFile } from "./types";

const END_SIGNATURE = 0x06054b50;
const ZIP64_END_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ENTRY_SIGNATURE = 0x02014b50;
const DIGITAL_SIGNATURE = 0x05054b50;
const END_BYTES = 22;
const ENTRY_BYTES = 46;
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 100_000;
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»" +
  "░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀" +
  "αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

type Directory = { offset: bigint; size: bigint; count: bigint };

async function readAt(
  file: FileHandle,
  position: number,
  length: number,
): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(
      bytes,
      offset,
      length - offset,
      position + offset,
    );
    if (!bytesRead) throw new Error("Unexpected end of ZIP file");
    offset += bytesRead;
  }
  return bytes;
}

function findEndRecord(tail: Buffer): number {
  for (let i = tail.length - END_BYTES; i >= 0; i--) {
    if (
      tail.readUInt32LE(i) === END_SIGNATURE &&
      i + END_BYTES + tail.readUInt16LE(i + 20) === tail.length
    ) {
      return i;
    }
  }
  return -1;
}

async function readZip64Directory(
  file: FileHandle,
  endOffset: number,
): Promise<Directory | undefined> {
  const locatorOffset = endOffset - 20;
  if (locatorOffset < 56) return undefined;
  const locator = await readAt(file, locatorOffset, 20);
  if (
    locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE ||
    locator.readUInt32LE(4) !== 0 ||
    locator.readUInt32LE(16) !== 1
  ) {
    return undefined;
  }
  const recordOffset = locator.readBigUInt64LE(8);
  if (recordOffset + 56n > BigInt(locatorOffset)) return undefined;
  return parseZip64EndRecord(
    await readAt(file, Number(recordOffset), 56),
    recordOffset,
    BigInt(locatorOffset),
  );
}

function parseZip64EndRecord(
  end: Buffer,
  recordOffset: bigint,
  locatorOffset: bigint,
): Directory | undefined {
  if (
    end.readUInt32LE(0) !== ZIP64_END_SIGNATURE ||
    end.readBigUInt64LE(4) < 44n ||
    recordOffset + 12n + end.readBigUInt64LE(4) !== locatorOffset ||
    end.readUInt32LE(16) !== 0 ||
    end.readUInt32LE(20) !== 0 ||
    end.readBigUInt64LE(24) !== end.readBigUInt64LE(32)
  ) {
    return undefined;
  }
  const size = end.readBigUInt64LE(40);
  const offset = end.readBigUInt64LE(48);
  if (offset + size > recordOffset) return undefined;
  return { count: end.readBigUInt64LE(32), size, offset };
}

async function readDirectory(
  file: FileHandle,
  fileSize: number,
): Promise<Directory | undefined> {
  const tailOffset = Math.max(0, fileSize - END_BYTES - 0xffff);
  const tail = await readAt(file, tailOffset, fileSize - tailOffset);
  const end = findEndRecord(tail);
  if (end < 0) return undefined;
  const endOffset = tailOffset + end;
  const count = tail.readUInt16LE(end + 10);
  const size = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    const zip64 = await readZip64Directory(file, endOffset);
    if (zip64) return zip64;
  }
  if (
    tail.readUInt32LE(end + 4) !== 0 ||
    tail.readUInt16LE(end + 8) !== count ||
    offset + size > endOffset
  ) {
    return undefined;
  }
  return {
    count: BigInt(count),
    size: BigInt(size),
    offset: BigInt(offset),
  };
}

function decodeName(name: Buffer, extra: Buffer, flags: number): string {
  if (flags & 0x0800) return name.toString("utf8");
  // The Info-ZIP Unicode Path field is tied to the original filename by CRC.
  for (let i = 0; i + 4 <= extra.length;) {
    const type = extra.readUInt16LE(i);
    const length = extra.readUInt16LE(i + 2);
    i += 4;
    if (i + length > extra.length) break;
    if (
      type === 0x7075 &&
      length > 5 &&
      extra[i] === 1 &&
      extra.readUInt32LE(i + 1) === crc32(name)
    ) {
      return extra.toString("utf8", i + 5, i + length);
    }
    i += length;
  }
  return name
    .toString("latin1")
    .replace(
      /[\x80-\xff]/g,
      (char) => CP437_HIGH[char.charCodeAt(0) - 128],
    );
}

function readDirectoryEntry(
  bytes: Buffer,
  offset: number,
): { next: number; name?: string } | undefined {
  const start = offset + ENTRY_BYTES;
  if (
    start > bytes.length ||
    bytes.readUInt32LE(offset) !== ENTRY_SIGNATURE
  ) {
    return undefined;
  }
  const nameEnd = start + bytes.readUInt16LE(offset + 28);
  const extraEnd = nameEnd + bytes.readUInt16LE(offset + 30);
  const next = extraEnd + bytes.readUInt16LE(offset + 32);
  if (next > bytes.length) return undefined;
  const flags = bytes.readUInt16LE(offset + 8);
  const attributes = bytes.readUInt32LE(offset + 38);
  if (attributes & 0x10 || flags & 0x2000) return { next };
  const name = decodeName(
    bytes.subarray(start, nameEnd),
    bytes.subarray(nameEnd, extraEnd),
    flags,
  ).replaceAll("\\", "/");
  return { next, name };
}

function hasDirectorySignature(bytes: Buffer, offset: number): boolean {
  return (
    offset + 6 <= bytes.length &&
    bytes.readUInt32LE(offset) === DIGITAL_SIGNATURE &&
    offset + 6 + bytes.readUInt16LE(offset + 4) === bytes.length
  );
}

function parseMemberNames(bytes: Buffer, count: number): string[] {
  const names = new Set<string>();
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const entry = readDirectoryEntry(bytes, offset);
    if (!entry) return [];
    const { name, next } = entry;
    offset = next;
    if (name && !name.includes("\0") && !name.endsWith("/"))
      names.add(name);
  }
  // A digital signature may follow the file headers inside the directory.
  if (offset !== bytes.length && !hasDirectorySignature(bytes, offset)) {
    return [];
  }
  return [...names];
}

async function readMemberNames(file: FileHandle, share: ShareCatalogFile) {
  const before = await file.stat();
  if (before.size !== share.size || before.mtimeMs !== share.mtimeMs)
    return [];
  const dir = await readDirectory(file, share.size);
  if (
    !dir ||
    dir.count > BigInt(MAX_DIRECTORY_ENTRIES) ||
    dir.size > BigInt(MAX_DIRECTORY_BYTES) ||
    dir.count * BigInt(ENTRY_BYTES) > dir.size
  ) {
    return [];
  }
  const bytes = await readAt(file, Number(dir.offset), Number(dir.size));
  const after = await file.stat();
  if (before.size !== after.size || before.ctimeMs !== after.ctimeMs) {
    return [];
  }
  return parseMemberNames(bytes, Number(dir.count));
}

/** Read filenames from a single-disk ZIP without unpacking any entries. */
export async function readZipMemberNames(
  share: ShareCatalogFile,
  root: string,
): Promise<string[]> {
  try {
    const file = await openSharedFile(share.abs, root);
    try {
      return await readMemberNames(file, share);
    } finally {
      await file.close();
    }
  } catch {
    // An unreadable ZIP can still be found by its archive name.
    return [];
  }
}
