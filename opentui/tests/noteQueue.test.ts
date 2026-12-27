import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoteQueue, isNoteWorkerRunning } from "../src/noteQueue.js";
import { runNoteWorker } from "../src/noteWorker.js";
import { tryFileLock } from "../src/fileLock.js";
import { LibraryStore } from "../src/storage.js";
import { retryNoteQueue } from "../src/noteQueueOps.js";
import type { Video } from "../src/model.js";

const directories: string[] = [];
const queues: NoteQueue[] = [];
const workers: Promise<void>[] = [];
afterEach(async () => {
  for (const directory of directories) {
    chmodSync(directory, 0o700);
    try {
      const queue = new NoteQueue(
        directory,
        () => {},
        () => {},
      );
      queue.pause();
      await queue.close();
    } catch {
      /* Corrupt fixtures are deliberately unwritable. */
    }
  }
  for (const queue of queues.splice(0)) await queue.close();
  await Promise.all(workers.splice(0));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const temporary = () => {
  const directory = mkdtempSync(join(tmpdir(), "ytui-note-queue-"));
  directories.push(directory);
  return directory;
};
const video = (n = 0): Video => ({
  id: `demo${String(n).padStart(7, "0")}`,
  channel_id: "",
  channel: "Unknown creator",
  title: `Video ${n}`,
  duration: null,
  published: null,
  watched: false,
  later: true,
  dismissed: false,
});
const queueFile = (directory: string) => join(directory, "note-queue.json");
const saved = (directory: string) => JSON.parse(readFileSync(queueFile(directory), "utf8"));
const create = (directory: string, startWorker = () => {}, onChange = () => {}) => {
  const queue = new NoteQueue(directory, startWorker, onChange);
  queues.push(queue);
  return queue;
};
const launch = (directory: string, execute: Parameters<typeof runNoteWorker>[1]) => () => {
  const worker = Promise.resolve().then(() => runNoteWorker(directory, execute));
  workers.push(worker.catch(() => {}));
};
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 600; i++) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error("Timed out awaiting note queue fixture");
};
const deferred = () => {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("noteQueue commits compact immutable batches before detached serial execution and polls only changes", async () => {
  const directory = temporary();
  const gate = deferred();
  const calls: number[] = [];
  let changes = 0;
  const source = {
    ...video(),
    description: "Huge description".repeat(10000),
    history_events: ["2025-01-01T00:00:00Z"],
    note: "private note",
  };
  const queue = create(
    directory,
    launch(directory, async (item) => {
      calls.push(Number(item.id.slice(4)));
      expect(
        saved(directory).jobs.find((job: { video: Video }) => job.video.id === item.id).state,
      ).toBe("running");
      return calls.length === 1 ? gate.promise : "/notes/second.org";
    }),
    () => {
      changes++;
    },
  );
  expect(queue.paused).toBe(true);
  expect(queue.enqueue([source, video(1)], "summary")).toBe(2);
  expect(calls).toEqual([]);
  expect(saved(directory).schema_version).toBe(2);
  expect(saved(directory).paused).toBe(false);
  expect(saved(directory).jobs.map((job: { state: string }) => job.state)).toEqual([
    "pending",
    "pending",
  ]);
  expect(Object.keys(queue.jobs[0]!.video).sort()).toEqual(Object.keys(video()).sort());
  expect(Object.isFrozen(queue.jobs)).toBe(true);
  expect(Object.isFrozen(queue.jobs[0])).toBe(true);
  expect(Object.isFrozen(queue.jobs[0]!.video)).toBe(true);
  source.title = "Mutated outside queue";
  await until(() => calls.length === 1);
  expect(queue.jobs[0]!.video.title).toBe("Video 0");
  await Bun.sleep(20);
  expect(calls).toEqual([0]);
  gate.resolve("/notes/first.org");
  await until(() => queue.jobs.every((job) => job.state === "done"));
  expect(calls).toEqual([0, 1]);
  expect(changes).toBeGreaterThanOrEqual(2);
  const before = changes;
  queue.refresh();
  queue.refresh();
  expect(changes).toBe(before);
  expect(saved(directory).jobs[0].path).toBe("/notes/first.org");
  expect(statSync(queueFile(directory)).mode & 0o777).toBe(0o600);
});

test("noteQueue startup and refresh never launch or rewrite legacy recovery; explicit resume migrates running jobs", async () => {
  const directory = temporary();
  const original = JSON.stringify({
    schema_version: 1,
    jobs: [{ id: "old-job", video: video(), kind: "summary", state: "running" }],
  });
  writeFileSync(queueFile(directory), original);
  let calls = 0;
  const queue = create(
    directory,
    launch(directory, async () => {
      calls++;
      return "/notes/recovered.org";
    }),
  );
  expect(queue.jobs[0]!.state).toBe("running");
  expect(queue.paused).toBe(true);
  queue.refresh();
  await Bun.sleep(220);
  expect(calls).toBe(0);
  expect(readFileSync(queueFile(directory), "utf8")).toBe(original);
  expect(queue.enqueue([video()], "summary")).toBe(0);
  expect(() => queue.enqueue([video(1)], "summary")).toThrow("Resume paused jobs first with J");
  queue.resume();
  await until(() => queue.jobs[0]!.state === "done");
  expect(saved(directory).schema_version).toBe(2);
  expect(calls).toBe(1);
});

test("noteWorker refuses to recover orphaned running jobs without explicit resume, including v2 crash state", async () => {
  const directory = temporary();
  writeFileSync(
    queueFile(directory),
    JSON.stringify({
      schema_version: 2,
      paused: false,
      jobs: [{ id: "crashed", video: video(), kind: "summary", state: "running" }],
    }),
  );
  const queue = create(directory);
  let calls = 0;
  expect(queue.paused).toBe(true);
  expect(queue.workerRunning).toBe(false);
  await runNoteWorker(directory, async () => {
    calls++;
    return "/notes/unexpected.org";
  });
  expect(calls).toBe(0);
  expect(saved(directory).paused).toBe(true);
  expect(saved(directory).jobs[0].state).toBe("running");
});

test("noteQueue observers preserve a live running job; client close never aborts or pauses worker", async () => {
  const directory = temporary();
  const gate = deferred();
  let signal: AbortSignal | undefined;
  const owner = create(
    directory,
    launch(directory, async (_video, _kind, current) => {
      signal = current;
      return gate.promise;
    }),
  );
  owner.enqueue([video()], "summary");
  await until(() => !!signal);
  const observer = create(directory);
  expect(observer.workerRunning).toBe(true);
  expect(observer.paused).toBe(false);
  expect(observer.jobs[0]!.state).toBe("running");
  observer.resume();
  expect(saved(directory).jobs[0].state).toBe("running");
  await owner.close();
  expect(signal!.aborted).toBe(false);
  expect(saved(directory).paused).toBe(false);
  gate.resolve("/notes/after-client-close.org");
  await until(() => observer.jobs[0]?.state === "done");
  expect(() => owner.resume()).toThrow("closed");
  expect(() => owner.pause()).toThrow("closed");
  expect(() => owner.enqueue([video()], "summary")).toThrow("closed");
});

test("noteWorker failures retain sanitized errors and notePath and do not retry or stop unrelated jobs", async () => {
  const directory = temporary();
  let calls = 0;
  const queue = create(
    directory,
    launch(directory, async () => {
      if (calls++ === 0)
        throw Object.assign(new Error(`\u001b[31mFailure\n\u202e${"x".repeat(1000)}`), {
          notePath: "/notes/transcript.org",
        });
      return "/notes/success.org";
    }),
  );
  queue.enqueue([video(), video(1)], "transcript");
  await until(() => queue.jobs[1]!.state === "done");
  expect(queue.jobs[0]!.state).toBe("failed");
  expect(queue.jobs[0]!.path).toBe("/notes/transcript.org");
  expect(queue.jobs[0]!.error).toHaveLength(300);
  expect(queue.jobs[0]!.error).not.toMatch(/[\u0000-\u001f\u202e]/);
  queue.resume();
  await Bun.sleep(30);
  expect(calls).toBe(2);
  const restored = create(directory);
  expect(restored.jobs[0]!.path).toBe("/notes/transcript.org");
});

test("noteQueue pause persists across clients, aborts and drains the executor, and requires explicit resume", async () => {
  const directory = temporary();
  let calls = 0;
  let aborts = 0;
  let drained = false;
  const queue = create(
    directory,
    launch(directory, async (_video, _kind, signal) => {
      if (++calls > 1) return "/notes/resumed.org";
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborts++;
            setTimeout(() => {
              drained = true;
              resolve();
            }, 30);
          },
          { once: true },
        ),
      );
      signal.throwIfAborted();
      return "/notes/late.org";
    }),
  );
  queue.enqueue([video(), video(1)], "summary");
  await until(() => calls === 1);
  const observer = create(directory);
  observer.pause();
  expect(saved(directory).paused).toBe(true);
  await until(() => !isNoteWorkerRunning(directory));
  expect(drained).toBe(true);
  expect(aborts).toBe(1);
  queue.refresh();
  expect(queue.jobs.every((job) => job.state === "pending")).toBe(true);
  expect(queue.paused).toBe(true);
  await Bun.sleep(60);
  expect(calls).toBe(1);
  queue.resume();
  await until(() => queue.jobs.every((job) => job.state === "done"));
  expect(calls).toBe(3);
});

test("noteQueue rapid pause then resume cannot lose cancellation, and honors the latest resume", async () => {
  const directory = temporary();
  let calls = 0;
  let aborts = 0;
  const queue = create(
    directory,
    launch(directory, async (_video, _kind, signal) => {
      if (++calls === 1) {
        await new Promise<void>((resolve) =>
          signal.addEventListener(
            "abort",
            () => {
              aborts++;
              setTimeout(resolve, 20);
            },
            { once: true },
          ),
        );
        signal.throwIfAborted();
      }
      return "/notes/resumed.org";
    }),
  );
  queue.enqueue([video()], "summary");
  await until(() => calls === 1);
  queue.pause();
  queue.resume();
  await until(() => queue.jobs[0]?.state === "done");
  expect(queue.paused).toBe(false);
  expect(calls).toBe(2);
  expect(aborts).toBe(1);
});

test("noteQueue concurrent client enqueue and worker completion preserve every job, singleton and separate library lock", async () => {
  const directory = temporary();
  const gate = deferred();
  let calls = 0;
  const store = new LibraryStore(directory);
  try {
    const queue = create(
      directory,
      launch(directory, async () => {
        calls++;
        return calls === 1 ? gate.promise : "/notes/result.org";
      }),
    );
    queue.enqueue([video()], "summary");
    await until(() => calls === 1);
    const observer = create(
      directory,
      launch(directory, async () => {
        calls++;
        return "/notes/result.org";
      }),
    );
    expect(observer.enqueue([video(), video(1)], "summary")).toBe(1);
    expect(observer.enqueue([video()], "transcript")).toBe(1);
    expect(observer.enqueue([video()], "transcript")).toBe(0);
    await runNoteWorker(directory, async () => {
      throw new Error("A second singleton must not execute");
    });
    gate.resolve("/notes/first.org");
    await until(
      () => observer.jobs.length === 3 && observer.jobs.every((job) => job.state === "done"),
    );
    expect(calls).toBe(3);
    expect(observer.enqueue([video()], "summary")).toBe(1);
    await until(() => observer.jobs.every((job) => job.state === "done"));
    expect(calls).toBe(4);
  } finally {
    store.close();
  }
});

test("noteQueue worker idle handoff cannot lose an enqueue at final singleton release", async () => {
  const directory = temporary();
  let calls = 0;
  const queue = create(
    directory,
    launch(directory, async () => {
      calls++;
      return "/notes/result.org";
    }),
  );
  for (let i = 0; i < 20; i++) {
    queue.enqueue([video(i)], "summary");
    await until(
      () =>
        saved(directory).jobs.every((job: { state: string }) => job.state === "done") &&
        !isNoteWorkerRunning(directory),
    );
    queue.refresh();
    expect(queue.jobs.every((job) => job.state === "done")).toBe(true);
  }
  expect(calls).toBe(20);
});

test("noteQueue validates batches atomically, skips duplicates, and bounds batches to 100", () => {
  const directory = temporary();
  const queue = create(directory);
  expect(() =>
    queue.enqueue(
      Array.from({ length: 101 }, (_, n) => video(n)),
      "summary",
    ),
  ).toThrow("100");
  expect(() => queue.enqueue([video(), { ...video(1), id: "bad" }], "summary")).toThrow();
  expect(() =>
    queue.enqueue([{ ...video(), duration: undefined } as unknown as Video], "summary"),
  ).toThrow();
  expect(() => queue.enqueue([video()], "invalid" as "summary")).toThrow("Invalid note job kind");
  expect(queue.jobs).toHaveLength(0);
  expect(existsSync(queueFile(directory))).toBe(false);
  expect(
    queue.enqueue(
      Array.from({ length: 100 }, (_, n) => video(n)),
      "summary",
    ),
  ).toBe(100);
  expect(saved(directory).jobs).toHaveLength(100);
});

test("noteQueue caps history at 500, pruning oldest successes but never failures", () => {
  const directory = temporary();
  const jobs = Array.from({ length: 500 }, (_, n) => ({
    id: `job-${n}`,
    video: video(n),
    kind: "summary",
    state: n === 0 ? "failed" : "done",
    ...(n === 0 ? { error: "Failed fixture" } : { path: `/notes/${n}.org` }),
  }));
  writeFileSync(queueFile(directory), JSON.stringify({ schema_version: 1, jobs }));
  const queue = create(directory);
  expect(queue.enqueue([video(501), video(502)], "summary")).toBe(2);
  expect(queue.jobs).toHaveLength(500);
  expect(queue.jobs[0]!.id).toBe("job-0");
  expect(queue.jobs[1]!.id).toBe("job-3");
  const full = {
    schema_version: 2,
    paused: true,
    jobs: jobs.map((job) => ({ ...job, state: "failed", error: "Failure", path: undefined })),
  };
  const original = JSON.stringify(full);
  writeFileSync(queueFile(directory), original);
  expect(() => queue.enqueue([video(503)], "summary")).toThrow("500");
  expect(readFileSync(queueFile(directory), "utf8")).toBe(original);
});

test("noteQueue fails cleanly on a busy transaction without blocking or overwriting", () => {
  const directory = temporary();
  const queue = create(directory);
  const lock = tryFileLock(join(directory, "note-queue.lock"))!;
  try {
    const start = performance.now();
    expect(() => queue.enqueue([video()], "summary")).toThrow("busy");
    expect(performance.now() - start).toBeLessThan(200);
    expect(existsSync(queueFile(directory))).toBe(false);
  } finally {
    lock.close();
  }
  expect(queue.enqueue([video()], "summary")).toBe(1);
});

test("noteQueue failed durable commit rolls back memory, never launches, and close never writes", async () => {
  const directory = temporary();
  let launches = 0;
  const queue = create(directory, () => {
    launches++;
  });
  // Create the lock before denying creation of new files in the data directory.
  tryFileLock(join(directory, "note-queue.lock"))!.close();
  chmodSync(directory, 0o500);
  try {
    expect(() => queue.enqueue([video()], "summary")).toThrow("Could not persist note queue");
    expect(queue.jobs).toHaveLength(0);
    expect(queue.error).not.toContain(directory);
    expect(launches).toBe(0);
    await queue.close();
    expect(existsSync(queueFile(directory))).toBe(false);
  } finally {
    chmodSync(directory, 0o700);
  }
});

test("noteWorker never executes before durable running transition and retains crash state on completion write failure", async () => {
  const directory = temporary();
  let calls = 0;
  const queue = create(directory);
  queue.enqueue([video(), video(1)], "summary");
  chmodSync(directory, 0o500);
  try {
    await expect(
      runNoteWorker(directory, async () => {
        calls++;
        return "/notes/unexpected.org";
      }),
    ).rejects.toThrow("Could not persist");
    expect(calls).toBe(0);
    expect(saved(directory).jobs[0].state).toBe("pending");
  } finally {
    chmodSync(directory, 0o700);
  }
  try {
    await expect(
      runNoteWorker(directory, async () => {
        calls++;
        chmodSync(directory, 0o500);
        return "/notes/committed.org";
      }),
    ).rejects.toThrow("Could not persist");
    expect(calls).toBe(1);
    expect(saved(directory).jobs.map((job: { state: string }) => job.state)).toEqual([
      "running",
      "pending",
    ]);
  } finally {
    chmodSync(directory, 0o700);
  }
  queue.refresh();
  expect(queue.paused).toBe(true);
});

test("noteQueue refresh errors never rewrite corrupt state and notify only on changes", () => {
  const directory = temporary();
  let changes = 0;
  const queue = create(
    directory,
    () => {},
    () => {
      changes++;
    },
  );
  writeFileSync(queueFile(directory), "broken");
  queue.refresh();
  expect(queue.error).toContain("Invalid or unsupported");
  expect(changes).toBe(1);
  queue.refresh();
  expect(changes).toBe(1);
  expect(readFileSync(queueFile(directory), "utf8")).toBe("broken");
});

test("noteQueue rejects corrupt, future, inconsistent, oversized and invalid-video schemas without overwriting", () => {
  const valid = { id: "job-1", video: video(), kind: "summary", state: "pending" };
  const variants: unknown[] = [
    null,
    [],
    { schema_version: 3, jobs: [] },
    { schema_version: 2, jobs: [] },
    { schema_version: 2, paused: "false", jobs: [] },
    { schema_version: 2, paused: false, pause_generation: -1, jobs: [] },
    { schema_version: 1, jobs: {} },
    ...[
      { ...valid, state: "unknown" },
      { ...valid, kind: "download" },
      { ...valid, video: { ...video(), id: "bad" } },
      { ...valid, video: { ...video(), watched: "true" } },
      { ...valid, video: { ...video(), duration: -1 } },
      { ...valid, state: "done" },
      { ...valid, state: "failed", error: "unsafe\nerror" },
      { ...valid, path: "/unexpected/path" },
    ].map((job) => ({ schema_version: 1, jobs: [job] })),
    { schema_version: 1, jobs: [valid, valid] },
    { schema_version: 1, jobs: [valid, { ...valid, id: "job-2", state: "running" }] },
    {
      schema_version: 2,
      paused: false,
      jobs: [0, 1].map((n) => ({ ...valid, id: `job-${n}`, video: video(n), state: "running" })),
    },
    {
      schema_version: 1,
      jobs: Array.from({ length: 501 }, (_, n) => ({ ...valid, id: `job-${n}`, video: video(n) })),
    },
  ];
  for (const original of [
    "not json",
    ...variants.map((item) => JSON.stringify(item)),
    " ".repeat(8 * 1024 * 1024 + 1),
  ]) {
    const directory = temporary();
    writeFileSync(queueFile(directory), original);
    expect(() => create(directory)).toThrow("Invalid or unsupported note queue");
    expect(readFileSync(queueFile(directory), "utf8")).toBe(original);
  }
});

for (const signal of ["SIGTERM", "SIGINT"] as const)
  test(`noteWorker ${signal} drains and pauses a separate process without acquiring the library lock`, async () => {
    const directory = temporary();
    const queue = create(directory);
    queue.enqueue([video(), video(1)], "summary");
    const module = new URL("../src/noteWorker.ts", import.meta.url).href;
    const fixture = join(directory, "signal-worker.ts");
    writeFileSync(
      fixture,
      `import { runNoteWorker } from ${JSON.stringify(module)};\nawait runNoteWorker(${JSON.stringify(directory)}, async (_video, _kind, signal) => { await new Promise((resolve) => signal.addEventListener("abort", () => setTimeout(resolve, 40), {once:true})); signal.throwIfAborted(); return "/notes/unexpected.org" });`,
    );
    const store = new LibraryStore(directory);
    const child = Bun.spawn([process.execPath, fixture], { stdout: "pipe", stderr: "pipe" });
    try {
      await until(() => saved(directory).jobs[0].state === "running");
      child.kill(signal);
      expect(await child.exited).toBe(0);
      expect(await new Response(child.stderr).text()).toBe("");
      expect(saved(directory).paused).toBe(true);
      expect(saved(directory).jobs.map((job: { state: string }) => job.state)).toEqual([
        "pending",
        "pending",
      ]);
      expect(isNoteWorkerRunning(directory)).toBe(false);
    } finally {
      child.kill();
      await child.exited;
      store.close();
    }
  });

test("noteWorker process crash releases flock but never retries in-progress work without explicit resume", async () => {
  const directory = temporary();
  const seed = create(directory);
  seed.enqueue([video()], "summary");
  const module = new URL("../src/noteWorker.ts", import.meta.url).href;
  const fixture = join(directory, "crash-worker.ts");
  writeFileSync(
    fixture,
    `import { runNoteWorker } from ${JSON.stringify(module)};\nawait runNoteWorker(${JSON.stringify(directory)}, async () => { return new Promise(() => { setInterval(() => {}, 1000) }); });`,
  );
  const child = Bun.spawn([process.execPath, fixture], { stdout: "pipe", stderr: "pipe" });
  try {
    await until(() => saved(directory).jobs[0].state === "running");
    expect(isNoteWorkerRunning(directory)).toBe(true);
    child.kill("SIGKILL");
    await child.exited;
    expect(isNoteWorkerRunning(directory)).toBe(false);
    const original = readFileSync(queueFile(directory), "utf8");
    let calls = 0;
    const queue = create(
      directory,
      launch(directory, async () => {
        calls++;
        return "/notes/recovered.org";
      }),
    );
    queue.refresh();
    await Bun.sleep(220);
    expect(queue.paused).toBe(true);
    expect(queue.jobs[0]!.state).toBe("running");
    expect(calls).toBe(0);
    expect(readFileSync(queueFile(directory), "utf8")).toBe(original);
    expect(queue.enqueue([video()], "summary")).toBe(0);
    expect(() => queue.enqueue([video(1)], "summary")).toThrow("Resume paused jobs first with J");
    queue.resume();
    await until(() => queue.jobs[0]!.state === "done");
    expect(calls).toBe(1);
  } finally {
    child.kill();
    await child.exited;
  }
});

test("pause retains an already-published successful note instead of retrying it", async () => {
  const directory = temporary();
  const publication = deferred();
  let calls = 0;
  const queue = create(
    directory,
    launch(directory, async () => {
      calls++;
      return publication.promise;
    }),
  );
  queue.enqueue([video(), video(1)], "summary");
  await until(() => calls === 1);
  queue.pause();
  publication.resolve("/notes/already-published.org");
  await until(() => !isNoteWorkerRunning(directory));
  queue.refresh();
  expect(queue.jobs[0]!.state).toBe("done");
  expect(queue.jobs[0]!.path).toBe("/notes/already-published.org");
  expect(queue.jobs[1]!.state).toBe("pending");
  expect(queue.paused).toBe(true);
  expect(calls).toBe(1);
});

test("submissions wait asynchronously for a starting worker without auto-resuming interrupted jobs", async () => {
  const directory = temporary();
  let launches = 0;
  let calls = 0;
  const queue = create(directory, () => {
    if (++launches !== 1) return;
    workers.push(
      (async () => {
        await Bun.sleep(100);
        await runNoteWorker(directory, async () => {
          calls++;
          await Bun.sleep(20);
          return "/notes/result.org";
        });
      })(),
    );
  });
  queue.enqueue([video()], "summary");
  expect(await retryNoteQueue(() => queue.enqueue([video(1)], "summary"))).toBe(1);
  await until(() => queue.jobs.length === 2 && queue.jobs.every((job) => job.state === "done"));
  expect(calls).toBe(2);
});
