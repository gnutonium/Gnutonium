import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { reviewDownload, type Hold } from "../middleware/downloads";
import { ensureDir, errMsg } from "../shared";
import type { DownloadDependencies } from "./dependencies";
import type {
  DownloadJob,
  DownloadSource,
  DownloadTransferMode,
} from "./types";

/** Refuse in-place transfers and staging within the shared directory during review. */
export async function checkStaging(
  job: DownloadJob,
  shared: string,
): Promise<Hold | undefined> {
  if (path.resolve(job.destPath) === path.resolve(job.incompletePath))
    return {
      middlewareId: "gnutonium",
      reason: "Download review requires a separate staging file",
    };
  await ensureDir(shared);
  const [root, staging] = await Promise.all([
    fs.realpath(shared),
    fs.realpath(path.dirname(job.incompletePath)),
  ]);
  const rel = path.relative(root, staging);
  if (
    rel !== ".." &&
    !rel.startsWith(".." + path.sep) &&
    !path.isAbsolute(rel)
  )
    return {
      middlewareId: "gnutonium",
      reason: "Download review requires staging outside the shared folder",
    };
}

async function stagedFile(job: DownloadJob) {
  const file = await fs.lstat(job.incompletePath);
  if (!file.isFile() || file.nlink !== 1 || file.size !== job.fileSize)
    throw Error("Invalid staged download");
  return file;
}

function changed(before: Stats, after: Stats) {
  return (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.ctimeMs !== after.ctimeMs
  );
}

/** Reviewers may inspect the completed bytes but may not replace the file. */
export async function checkDownload(
  deps: DownloadDependencies,
  job: DownloadJob,
  source: DownloadSource,
  mode: DownloadTransferMode,
  signal: AbortSignal,
): Promise<Hold | undefined> {
  const reviewers = deps.pipeline?.completion();
  if (!reviewers?.length)
    return {
      middlewareId: "gnutonium",
      reason: "Waiting for a download review handler",
    };
  try {
    const invalid = await checkStaging(job, deps.config().downloadsDir);
    if (invalid) return invalid;
    const before = await stagedFile(job);
    const hold = await reviewDownload(
      reviewers,
      deps.emit,
      {
        descriptorIdHex: source.queryIdHex,
        jobId: job.id,
        fileName: job.fileName,
        fileSize: job.fileSize,
        sha1Urn: job.sha1Urn,
        destPath: job.destPath,
        incompletePath: job.incompletePath,
        mode,
      },
      signal,
      deps.reviewTimeoutMs ?? 60000,
    );
    if (hold) return hold;
    const after = await stagedFile(job);
    if (changed(before, after))
      throw Error("File changed during download review");
  } catch (error) {
    signal.throwIfAborted();
    return { middlewareId: "gnutonium", reason: errMsg(error) };
  }
}
