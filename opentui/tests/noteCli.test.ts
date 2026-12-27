import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LibraryStore } from "../src/storage.js";
import { runCommand } from "../src/process.js";
import { cleanup, executable, fixture, temporary } from "./fixtures.js";

const entry = new URL("../src/index.tsx", import.meta.url).pathname;
const active: { directory: string; config: string }[] = [];
const cli = (directory: string, config: string, ...args: string[]) =>
  runCommand([process.execPath, entry, "--data-dir", directory, "--config", config, ...args], {
    timeoutMs: 10_000,
  });
const waitFor = async (ready: () => boolean) => {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await Bun.sleep(20);
  }
  throw new Error("Timed out waiting for detached note worker");
};
const jobs = (directory: string): { state: string; path?: string }[] =>
  JSON.parse(readFileSync(join(directory, "note-queue.json"), "utf8")).jobs;

function setup() {
  const directory = temporary();
  const config = join(directory, "config.toml");
  const store = new LibraryStore(directory);
  store.update(() => fixture());
  mkdirSync(join(directory, "transcripts"));
  for (const video of fixture().videos.slice(0, 3))
    writeFileSync(join(directory, "transcripts", `${video.id}.txt`), "Synthetic source fact.");
  const calls = join(directory, "model-calls");
  const gate = join(directory, "gate");
  writeFileSync(gate, "wait");
  const model = executable(
    directory,
    `require('node:fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify({pid:process.pid,worker:process.ppid})+'\\n');while(require('node:fs').existsSync(${JSON.stringify(gate)})) await Bun.sleep(20);console.log(JSON.stringify({choices:[{message:{content:'Synthetic source fact [L1].'}}]}))`,
  );
  writeFileSync(
    config,
    `curl=${JSON.stringify(model)}\nyt_dlp='/fixture-no-network'\nthumbnail_mode='off'\nnotes_directory=${JSON.stringify(join(directory, "notes"))}\ntimeout_seconds=10\n[ai]\nendpoint='http://127.0.0.1:1234/v1'\nmodel='fixture'\n`,
  );
  active.push({ directory, config });
  return { directory, config, store, calls, gate };
}

afterEach(async () => {
  for (const { directory, config } of active.splice(0)) {
    await cli(directory, config, "--notes-pause").catch(() => {});
    for (let i = 0; i < 100; i++) {
      const status = await cli(directory, config, "--notes-status").catch(() => "{}");
      if (!JSON.parse(status).workerRunning) break;
      await Bun.sleep(20);
    }
  }
  cleanup();
});

test("standalone CLI detaches, coexists with the library writer, and serializes concurrent submissions", async () => {
  const { directory, config, store, calls, gate } = setup();
  try {
    const before = readFileSync(store.path, "utf8");
    await cli(directory, config, "--enqueue-summary", "demo0000000");
    await waitFor(() => existsSync(calls));
    const status = JSON.parse(await cli(directory, config, "--notes-status"));
    expect(status.workerRunning).toBe(true);
    expect(status.jobs[0].state).toBe("running");
    await Promise.all([
      cli(directory, config, "--enqueue-summary", "demo0000001"),
      cli(directory, config, "--enqueue-summary", "demo0000002"),
    ]);
    await cli(directory, config, "--enqueue-summary", "demo0000000");
    expect(jobs(directory)).toHaveLength(3);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
    rmSync(gate);
    await waitFor(() => jobs(directory).every((job) => job.state === "done"));
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(3);
    for (const job of jobs(directory))
      expect(readFileSync(job.path!, "utf8")).toContain("Synthetic source fact [L1].");
    expect(readFileSync(store.path, "utf8")).toBe(before);
  } finally {
    store.close();
  }
});

test("CLI pause cancels a detached model and only explicit resume runs pending work", async () => {
  const { directory, config, store, calls, gate } = setup();
  try {
    await cli(directory, config, "--enqueue-summary", "demo0000000");
    await waitFor(() => existsSync(calls));
    await cli(directory, config, "--notes-pause");
    await waitFor(() => jobs(directory)[0]?.state === "pending");
    const count = readFileSync(calls, "utf8").trim().split("\n").length;
    const status = JSON.parse(await cli(directory, config, "--notes-status"));
    expect(status.paused).toBe(true);
    rmSync(gate);
    await Bun.sleep(200);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(count);
    await expect(cli(directory, config, "--enqueue-summary", "demo0000001")).rejects.toThrow(
      "Resume",
    );
    await cli(directory, config, "--notes-resume");
    await waitFor(() => jobs(directory)[0]?.state === "done");
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(count + 1);
  } finally {
    store.close();
  }
});

test("foreground summary remains independently usable while TUI owns the library lock", async () => {
  const { directory, config, store, gate } = setup();
  try {
    rmSync(gate);
    const output = await cli(directory, config, "--summarize", "demo0000000");
    expect(readFileSync(output.trim(), "utf8")).toContain("Generation status: complete");
    await expect(cli(directory, config, "--notes-status", "--notes-resume")).rejects.toThrow(
      "Invalid note CLI arguments",
    );
  } finally {
    store.close();
  }
});

test("an active batch rejects a different config instead of silently using the wrong endpoint or notes directory", async () => {
  const { directory, config, store, calls, gate } = setup();
  const otherConfig = join(directory, "other-config.toml");
  const otherNotes = join(directory, "other-notes");
  writeFileSync(
    otherConfig,
    readFileSync(config, "utf8").replace(
      JSON.stringify(join(directory, "notes")),
      JSON.stringify(otherNotes),
    ),
  );
  try {
    await cli(directory, config, "--enqueue-summary", "demo0000000");
    await waitFor(() => existsSync(calls));
    await expect(cli(directory, otherConfig, "--enqueue-summary", "demo0000001")).rejects.toThrow(
      "different config",
    );
    await expect(cli(directory, otherConfig, "--notes-resume")).rejects.toThrow("different config");
    const status = JSON.parse(await cli(directory, otherConfig, "--notes-status"));
    expect(status.configPath).toBe(config);
    expect(jobs(directory)).toHaveLength(1);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
    rmSync(gate);
    await waitFor(() => jobs(directory)[0]?.state === "done");
    await cli(directory, otherConfig, "--enqueue-summary", "demo0000001");
    await waitFor(() => jobs(directory).length === 2 && jobs(directory)[1]?.state === "done");
    expect(jobs(directory)[1]!.path!.startsWith(otherNotes)).toBe(true);
  } finally {
    store.close();
  }
});
