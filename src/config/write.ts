import { writeAtomicText } from "../shared";

const pending = new Map<string, Promise<void>>();

/** Serialize atomic config writes so cache reservations cannot race periodic saves. */
export async function writeConfigJson(
  file: string,
  contents: string,
): Promise<void> {
  const previous = pending.get(file) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(() => writeAtomicText(file, contents));
  pending.set(file, task);
  try {
    await task;
  } finally {
    if (pending.get(file) === task) pending.delete(file);
  }
}
