import type net from "node:net";
import { MAX_HEADER_BYTES } from "../const";
import { toBuffer } from "../shared";
import {
  boundedHttpHeaderEnd,
  httpContentLength,
  parseHttpHeaders,
} from "../wire/http";

// Bound the received stream as well as any inflated representation.
export const MAX_BROWSE_HOST_BODY_BYTES = 16 * 1024 * 1024;

type BrowseResponse = { head: string; body: Buffer };

class BrowseBuffer {
  private bytes = Buffer.alloc(0);
  private length = 0;
  private headerEnd = 0;
  private expected?: number;

  private readHeader(previous: number): void {
    // A terminator can straddle chunks by up to three bytes.
    const start = Math.max(0, previous - 3);
    const end = Math.min(this.length, MAX_HEADER_BYTES);
    const cut = boundedHttpHeaderEnd(
      this.bytes.toString("latin1", start, end),
    );
    if (cut === -1) {
      if (this.length >= MAX_HEADER_BYTES)
        throw new Error("HTTP headers too large");
      return;
    }
    this.headerEnd = start + cut;
    const headers = parseHttpHeaders(
      this.bytes.toString("latin1", 0, this.headerEnd),
    );
    this.expected = httpContentLength(headers);
    if (
      this.expected !== undefined &&
      this.expected > MAX_BROWSE_HOST_BODY_BYTES
    ) {
      throw new Error("browse-host body too large");
    }
  }

  append(chunk: Buffer): boolean {
    const next = this.length + chunk.length;
    const limit = MAX_HEADER_BYTES + MAX_BROWSE_HOST_BODY_BYTES;
    if (next > limit) throw new Error("browse-host body too large");
    if (next > this.bytes.length) {
      const capacity = Math.min(
        limit,
        Math.max(4096, next, this.bytes.length * 2),
      );
      const grown = Buffer.allocUnsafe(capacity);
      this.bytes.copy(grown, 0, 0, this.length);
      this.bytes = grown;
    }
    const previous = this.length;
    chunk.copy(this.bytes, previous);
    this.length = next;
    if (!this.headerEnd) this.readHeader(previous);
    const received = this.length - this.headerEnd;
    if (received > MAX_BROWSE_HOST_BODY_BYTES)
      throw new Error("browse-host body too large");
    return this.expected !== undefined && received >= this.expected;
  }

  finish(closed: boolean): BrowseResponse {
    if (
      !this.headerEnd ||
      this.length - this.headerEnd < (this.expected ?? 0)
    ) {
      if (closed)
        throw new Error(
          "browse-host connection closed before response completed",
        );
      throw new Error(
        this.headerEnd
          ? "incomplete browse-host HTTP response body"
          : "missing browse-host HTTP response headers",
      );
    }
    return {
      head: this.bytes.toString("latin1", 0, this.headerEnd),
      body: this.bytes.subarray(
        this.headerEnd,
        this.expected === undefined
          ? this.length
          : this.headerEnd + this.expected,
      ),
    };
  }
}

/** Own connection and response listeners together, including close before connect. */
export function requestBrowseResponse(
  socket: net.Socket,
  request: string,
): Promise<BrowseResponse> {
  return new Promise((resolve, reject) => {
    const buffer = new BrowseBuffer();
    const cleanup = () => {
      socket.off("connect", onConnect);
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onClose);
      socket.off("error", fail);
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const finish = (closed: boolean) => {
      cleanup();
      try {
        resolve(buffer.finish(closed));
      } catch (error) {
        reject(error);
      }
    };
    const onConnect = () => {
      try {
        socket.write(request);
      } catch (error) {
        fail(error);
      }
    };
    const onData = (chunk: string | Buffer) => {
      try {
        if (buffer.append(toBuffer(chunk))) finish(false);
      } catch (error) {
        fail(error);
      }
    };
    const onEnd = () => finish(false);
    const onClose = () => finish(true);
    socket.once("connect", onConnect);
    socket.on("data", onData);
    socket.once("end", onEnd);
    socket.once("close", onClose);
    socket.once("error", fail);
  });
}
