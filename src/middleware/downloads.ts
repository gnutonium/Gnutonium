import { errMsg, ts } from "../shared";
import type { GnutellaEventListener } from "../types";
import { Step, type Pipeline } from "./pipeline";
import type { MiddlewareInputs } from "./types";

type Completion = MiddlewareInputs["download.complete"];

export type Hold = { reason: string; middlewareId: string };

/** Run the completion chain within one cancellable review deadline. */
export async function reviewDownload(
  reviewers: ReturnType<Pipeline["completion"]>,
  emit: GnutellaEventListener,
  input: Completion,
  parent: AbortSignal,
  timeoutMs: number,
): Promise<Hold | undefined> {
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new Error("Download review timed out")),
    timeoutMs,
  );
  const signal = AbortSignal.any([parent, deadline.signal]);
  const cancelled = new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
  const id = {
    hook: "download.complete" as const,
    jobId: input.jobId,
    descriptorIdHex: input.descriptorIdHex,
    middlewareId: "gnutonium",
  };
  try {
    for (const entry of reviewers) {
      signal.throwIfAborted();
      id.middlewareId = entry.id;
      const step = new Step(emit, { ...id });
      const result = step.invoke<"download.complete">(
        entry.handle,
        input,
        { signal },
      );
      if (result) await Promise.race([result, cancelled]);
      signal.throwIfAborted();
      if (step.rejection !== undefined)
        return { middlewareId: entry.id, reason: step.rejection };
    }
  } catch (error) {
    parent.throwIfAborted();
    const message = errMsg(error);
    emit({ ...id, type: "MIDDLEWARE_ERROR", at: ts(), message });
    return { middlewareId: id.middlewareId, reason: message };
  } finally {
    clearTimeout(timer);
  }
}
