import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { clean, emptyLibrary, validateLibrary, type Video } from "./model.js";
import { atomicWrite } from "./storage.js";
import { tryFileLock } from "./fileLock.js";

export type NoteKind = "summary" | "transcript";
export type NoteJob = Readonly<{
  id: string;
  video: Readonly<Video>;
  kind: NoteKind;
  state: "pending" | "running" | "done" | "failed";
  path?: string;
  error?: string;
}>;

const MAX_BATCH = 100;
const MAX_JOBS = 500;
const invalidQueue = () => new Error("Invalid or unsupported note queue; refusing to modify it");
export const noteQueueText = (value: string, limit: number) =>
  clean(value.slice(0, limit * 4), limit);
export const validNotePath = (value: unknown): value is string =>
  typeof value === "string" && !!value && isAbsolute(value) && value === noteQueueText(value, 4096);
const active = (job: NoteJob) => job.state === "pending" || job.state === "running";

// Persist only the fields required to execute a job, never descriptions or imported history.
function snapshot(video: Video): Readonly<Video> {
  validateLibrary({ ...emptyLibrary(), videos: [video] });
  if (
    !(video.duration === null || typeof video.duration === "number") ||
    !(video.published === null || typeof video.published === "number")
  )
    throw invalidQueue();
  return Object.freeze({
    id: video.id,
    channel_id: video.channel_id,
    channel: noteQueueText(video.channel, 500),
    title: noteQueueText(video.title, 500),
    duration: video.duration,
    published: video.published,
    watched: video.watched,
    later: video.later,
    dismissed: video.dismissed,
  });
}

export type NoteQueueState = {
  schema_version: 2;
  paused: boolean;
  pause_generation: number;
  config_path?: string;
  jobs: readonly NoteJob[];
};

/** Reads are side-effect free, including legacy migration and crash detection. */
export function readNoteQueue(directory: string): NoteQueueState {
  let value: unknown;
  try {
    const path = join(directory, "note-queue.json");
    if (statSync(path).size > 8 * 1024 * 1024) throw invalidQueue();
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      return { schema_version: 2, paused: true, pause_generation: 0, jobs: Object.freeze([]) };
    throw invalidQueue();
  }
  try {
    if (!value || typeof value !== "object") throw invalidQueue();
    const data = value as {
      schema_version?: unknown;
      paused?: unknown;
      pause_generation?: unknown;
      config_path?: unknown;
      jobs?: unknown;
    };
    if (
      ![1, 2].includes(data.schema_version as number) ||
      !Array.isArray(data.jobs) ||
      data.jobs.length > MAX_JOBS
    )
      throw invalidQueue();
    if (
      data.schema_version === 2 &&
      (typeof data.paused !== "boolean" ||
        (data.pause_generation !== undefined &&
          (!Number.isSafeInteger(data.pause_generation) || (data.pause_generation as number) < 0)))
    )
      throw invalidQueue();
    if (data.config_path !== undefined && !validNotePath(data.config_path)) throw invalidQueue();
    const ids = new Set<string>();
    const keys = new Set<string>();
    let running = 0;
    const jobs = data.jobs.map((item: unknown): NoteJob => {
      if (!item || typeof item !== "object") throw invalidQueue();
      const job = item as NoteJob;
      if (
        typeof job.id !== "string" ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(job.id) ||
        ids.has(job.id) ||
        !["summary", "transcript"].includes(job.kind) ||
        !["pending", "running", "done", "failed"].includes(job.state)
      )
        throw invalidQueue();
      ids.add(job.id);
      const video = snapshot(job.video);
      if (job.video.title !== video.title || job.video.channel !== video.channel)
        throw invalidQueue();
      if (job.path !== undefined && !validNotePath(job.path)) throw invalidQueue();
      if (
        job.error !== undefined &&
        (typeof job.error !== "string" || !job.error || job.error !== noteQueueText(job.error, 300))
      )
        throw invalidQueue();
      if (
        (job.state === "done" && job.path === undefined) ||
        (!["done", "failed"].includes(job.state) && job.path !== undefined) ||
        (job.state === "failed") !== (job.error !== undefined)
      )
        throw invalidQueue();
      if (active(job)) {
        const key = `${video.id}:${job.kind}`;
        if (keys.has(key)) throw invalidQueue();
        keys.add(key);
      }
      if (job.state === "running" && ++running > 1) throw invalidQueue();
      return Object.freeze({
        id: job.id,
        video,
        kind: job.kind,
        state: job.state,
        ...(job.path === undefined ? {} : { path: job.path }),
        ...(job.error === undefined ? {} : { error: job.error }),
      });
    });
    return {
      schema_version: 2,
      paused: data.schema_version === 1 ? true : (data.paused as boolean),
      pause_generation:
        data.schema_version === 1 ? 0 : ((data.pause_generation as number | undefined) ?? 0),
      ...(data.config_path === undefined ? {} : { config_path: data.config_path as string }),
      jobs: Object.freeze(jobs),
    };
  } catch {
    throw invalidQueue();
  }
}

export class NoteQueueBusyError extends Error {
  constructor() {
    super("Note queue is busy; try again");
  }
}

export class NoteQueueNeedsResumeError extends Error {
  constructor() {
    super("Resume paused jobs first with J");
  }
}

/** Callback must be synchronous: no executor, network, or child wait under this lock. */
export function noteQueueTransaction<T>(
  directory: string,
  action: (state: NoteQueueState) => T,
): T {
  const lock = tryFileLock(join(directory, "note-queue.lock"));
  if (!lock) throw new NoteQueueBusyError();
  try {
    return action(readNoteQueue(directory));
  } finally {
    lock.close();
  }
}

export function writeNoteQueue(directory: string, state: NoteQueueState): void {
  try {
    atomicWrite(join(directory, "note-queue.json"), `${JSON.stringify(state)}\n`);
  } catch {
    throw new Error("Could not persist note queue; no further work was started");
  }
}

export function isNoteWorkerRunning(directory: string): boolean {
  const lock = tryFileLock(join(directory, "note-worker.lock"));
  if (!lock) return true;
  lock.close();
  return false;
}

/** A polling client only. Closing it never pauses or aborts the detached worker. */
export class NoteQueue {
  private current: NoteQueueState;
  private isPaused = true;
  private running = false;
  private closed = false;
  private currentError: string | undefined;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly directory: string,
    private readonly startWorker: () => void,
    private readonly onChange: () => void,
    private readonly configPath?: string,
  ) {
    if (configPath !== undefined && !validNotePath(configPath))
      throw new Error("Note worker config path must be an absolute, safe path");
    this.current = readNoteQueue(directory);
    this.running = isNoteWorkerRunning(directory);
    this.isPaused = this.current.paused || (!this.running && this.current.jobs.some(active));
    this.timer = setInterval(() => this.refresh(), 200);
    this.timer.unref();
  }

  get jobs(): readonly NoteJob[] {
    return this.current.jobs;
  }
  get paused(): boolean {
    return this.isPaused;
  }
  get error(): string | undefined {
    return this.currentError;
  }
  get workerRunning(): boolean {
    return this.running;
  }

  private fingerprint() {
    return JSON.stringify([this.current, this.isPaused, this.running, this.currentError]);
  }
  private notify(before: string) {
    if (before === this.fingerprint()) return;
    try {
      this.onChange();
    } catch {
      /* Rendering cannot invalidate a durable commit. */
    }
  }

  refresh(): void {
    if (this.closed) return;
    const before = this.fingerprint();
    try {
      const current = readNoteQueue(this.directory);
      const running = isNoteWorkerRunning(this.directory);
      this.current = current;
      this.running = running;
      this.isPaused = current.paused || (!running && current.jobs.some(active));
      this.currentError = undefined;
    } catch (error) {
      this.currentError = error instanceof Error ? error.message : "Could not read note queue";
      this.isPaused = true;
    }
    this.notify(before);
  }

  private update(action: (state: NoteQueueState) => NoteQueueState): void {
    if (this.closed) throw new Error("Note queue is closed");
    const before = this.fingerprint();
    try {
      noteQueueTransaction(this.directory, (state) => {
        const next = action(state);
        if (next !== state) writeNoteQueue(this.directory, next);
      });
      this.refresh();
    } catch (error) {
      this.currentError = error instanceof Error ? error.message : "Could not update note queue";
      this.notify(before);
      throw error;
    }
  }

  private bindConfig(state: NoteQueueState): NoteQueueState {
    if (!this.configPath) return state;
    if (state.jobs.some(active) && state.config_path && state.config_path !== this.configPath)
      throw new Error(
        "Pending note jobs use a different config; use their original --config path before enqueueing or resuming",
      );
    return { ...state, config_path: this.configPath };
  }

  enqueue(videos: readonly Video[], kind: NoteKind): number {
    if (kind !== "summary" && kind !== "transcript") throw new Error("Invalid note job kind");
    if (videos.length > MAX_BATCH) throw new Error("Note batches are limited to 100 videos");
    const snapshots = videos.map(snapshot);
    let count = 0;
    this.update((state) => {
      const keys = new Set(state.jobs.filter(active).map((job) => `${job.video.id}:${job.kind}`));
      const added: NoteJob[] = [];
      for (const video of snapshots) {
        const key = `${video.id}:${kind}`;
        if (keys.has(key)) continue;
        keys.add(key);
        added.push({ id: randomUUID(), video, kind, state: "pending" });
      }
      if (!added.length) return state;
      if (state.jobs.some(active)) {
        if (state.paused) throw new Error("Resume paused jobs first with J");
        if (!isNoteWorkerRunning(this.directory)) throw new NoteQueueNeedsResumeError();
      }
      const remove = Math.max(0, state.jobs.length + added.length - MAX_JOBS);
      const done = state.jobs.filter((job) => job.state === "done").slice(0, remove);
      if (done.length < remove) throw new Error("Note queue is full (500 jobs)");
      const pruned = new Set(done.map((job) => job.id));
      count = added.length;
      return {
        ...this.bindConfig(state),
        paused: false,
        jobs: [...state.jobs.filter((job) => !pruned.has(job.id)), ...added],
      };
    });
    if (count) this.launch();
    return count;
  }

  resume(): void {
    this.update((state) => ({
      ...this.bindConfig(state),
      paused: false,
      jobs: isNoteWorkerRunning(this.directory)
        ? state.jobs
        : state.jobs.map((job) => (job.state === "running" ? { ...job, state: "pending" } : job)),
    }));
    this.launch();
  }

  pause(): void {
    this.update((state) => {
      if (state.pause_generation === Number.MAX_SAFE_INTEGER)
        throw new Error("Note queue pause generation exhausted");
      return { ...state, paused: true, pause_generation: state.pause_generation + 1 };
    });
  }

  private launch() {
    try {
      this.startWorker();
    } catch {
      const before = this.fingerprint();
      this.currentError = "Could not start note worker; resume to try again";
      this.notify(before);
      throw new Error(this.currentError);
    }
    this.refresh();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
  }
}
