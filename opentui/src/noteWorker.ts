import { join } from "node:path";
import type { Video } from "./model.js";
import { tryFileLock } from "./fileLock.js";
import {
  NoteQueueBusyError,
  noteQueueText,
  noteQueueTransaction,
  readNoteQueue,
  validNotePath,
  writeNoteQueue,
  type NoteJob,
  type NoteKind,
  type NoteQueueState,
} from "./noteQueue.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Serial detached executor. The caller supplies bounded, abortable work and owns child reaping. */
export async function runNoteWorker(
  directory: string,
  execute: (video: Video, kind: NoteKind, signal: AbortSignal) => Promise<string>,
): Promise<void> {
  const singleton = tryFileLock(join(directory, "note-worker.lock"));
  if (!singleton) return;
  let stopping = false;
  let controller: AbortController | undefined;
  let pollError: unknown;
  let generation = 0;
  const stop = () => {
    stopping = true;
    controller?.abort();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const polling = setInterval(() => {
    if (!controller) return;
    try {
      const state = readNoteQueue(directory);
      if (state.paused || state.pause_generation !== generation) controller.abort();
    } catch (error) {
      pollError = error;
      controller.abort();
    }
  }, 50);
  polling.unref();

  const transaction = async <T>(action: (state: NoteQueueState) => T): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return noteQueueTransaction(directory, action);
      } catch (error) {
        if (!(error instanceof NoteQueueBusyError) || attempt >= 500) throw error;
      }
      await sleep(10);
    }
  };

  try {
    for (;;) {
      const selected = await transaction(
        (state): { job: NoteJob; generation: number } | undefined => {
          // Never infer that an existing running record is safe to retry. Only explicit resume
          // may recover it after confirming the previous singleton has gone away.
          if (stopping || state.jobs.some((job) => job.state === "running")) {
            writeNoteQueue(directory, { ...state, paused: true });
            singleton.close();
            return undefined;
          }
          const job = !state.paused && state.jobs.find((entry) => entry.state === "pending");
          if (!job) {
            // Final empty check and singleton release share the queue transaction. An enqueue
            // either precedes this check (and is consumed) or follows the unlock (and launches).
            singleton.close();
            return undefined;
          }
          writeNoteQueue(directory, {
            ...state,
            jobs: state.jobs.map((entry) =>
              entry.id === job.id ? { ...entry, state: "running" } : entry,
            ),
          });
          return { job, generation: state.pause_generation };
        },
      );
      if (!selected) return;
      const { job } = selected;
      generation = selected.generation;
      controller = new AbortController();
      if (stopping) controller.abort();
      let next: NoteJob;
      try {
        controller.signal.throwIfAborted();
        const path = await execute({ ...job.video }, job.kind, controller.signal);
        if (!validNotePath(path)) throw new Error("Invalid note output path");
        next = { ...job, state: "done", path };
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
          // An executor-originated cancellation also requires explicit resume.
          if (!controller.signal.aborted) stopping = true;
          next = { ...job, state: "pending" };
        } else {
          const notePath = (error as { notePath?: unknown } | null)?.notePath;
          next = {
            ...job,
            state: "failed",
            error:
              error instanceof Error
                ? noteQueueText(error.message, 300) || "Note job failed"
                : "Note job failed",
            ...(validNotePath(notePath) ? { path: notePath } : {}),
          };
        }
      }
      if (pollError) throw pollError;
      const aborted = controller.signal.aborted;
      await transaction((state) => {
        const cancelled =
          aborted || stopping || state.paused || state.pause_generation !== generation;
        writeNoteQueue(directory, {
          ...state,
          paused: stopping || state.paused,
          jobs: state.jobs.map((entry) =>
            entry.id === job.id
              ? next.state === "done" || !cancelled
                ? next
                : { ...job, state: "pending" }
              : entry,
          ),
        });
      });
      controller = undefined;
    }
  } finally {
    clearInterval(polling);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    controller?.abort();
    singleton.close();
  }
}
