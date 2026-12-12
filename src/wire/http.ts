import { boundedHeaderEnd } from "./handshake";

/** Bound headers without counting an already-arrived response body. */
export function boundedHttpHeaderEnd(raw: string): number {
  return boundedHeaderEnd(raw, "HTTP");
}

/** Parse an exact nonnegative HTTP byte count. */
export function httpByteCount(value: string, label: string): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number)) {
    throw new Error(`invalid ${label}`);
  }
  return number;
}

/** Parse an optional decimal length consistently for uploads, downloads and browse. */
export function httpContentLength(
  headers: Record<string, string>,
): number | undefined {
  const raw = headers["content-length"];
  if (raw === undefined) return undefined;
  return httpByteCount(raw, "Content-Length");
}

/** Parse HTTP headers without silently replacing conflicting framing fields. */
export function parseHttpHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines.slice(1)) {
    if (!line) break;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (
      ["content-length", "content-range", "transfer-encoding"].includes(
        name,
      ) &&
      out[name] !== undefined &&
      out[name] !== value
    ) {
      throw new Error(`conflicting HTTP ${name}`);
    }
    out[name] = value;
  }
  if (
    out["transfer-encoding"] !== undefined &&
    out["content-length"] !== undefined
  ) {
    throw new Error("unsupported Transfer-Encoding with Content-Length");
  }
  return out;
}
