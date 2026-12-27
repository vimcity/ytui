import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { indexMetadata, unresolvedVideos } from "../src/indexing.js";
import { loadRuntimeConfig } from "../src/config.js";
import { validateLibrary, visibleVideos, type Library } from "../src/model.js";
import { viewEntries } from "../src/sidebar.js";
import { cleanup, fixture, temporary, executable } from "./fixtures.js";
afterEach(cleanup);
function setup() {
  const dir = temporary();
  let library = fixture();
  library.videos = library.videos.slice(0, 3).map((v) => ({
    ...v,
    channel_id: "",
    title: "Unknown title (imported)",
    channel: "Unknown creator",
    later: true,
    watched: false,
    published: null,
    description: null,
    import_sources: ["Watch later-videos.csv"],
    history_events: ["2025-01-01T00:00:00Z"],
    decision: "do",
    note: "Keep",
  }));
  library.playlists.Art = library.videos.map((v) => v.id);
  const config = loadRuntimeConfig(join(dir, "none"));
  return {
    dir,
    config,
    current: () => library,
    commit: (transform: (l: Library) => Library) => {
      library = transform(library);
      validateLibrary(library);
    },
  };
}

test("metadata batches resolve ID-only entries with two bounded workers and preserve latest local intent", async () => {
  const s = setup();
  const log = join(s.dir, "calls");
  s.config.ytDlp = executable(
    s.dir,
    `const a=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify({args:a,event:'start'})+'\\n');await Bun.sleep(100);const id=new URL(a.at(-1)).searchParams.get('v');console.log(JSON.stringify({id,channel_id:'UC0000000000000000000003',channel:'Resolved fixture',title:'Resolved '+id,duration:123}));require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify({event:'end'})+'\\n')`,
  );
  const beforeOrder = [...s.current().playlists.Art!];
  const promise = indexMetadata({
    ...s,
    view: { kind: "later" },
    limit: 2,
    directory: s.dir,
    signal: new AbortController().signal,
  });
  await Bun.sleep(60);
  s.commit((l) => ({
    ...l,
    videos: l.videos.map((v, i) => (i === 0 ? { ...v, later: false } : v)),
  }));
  const result = await promise;
  expect(result.resolved).toBe(2);
  expect(s.current().videos.filter((v) => v.details_fetched_at)).toHaveLength(2);
  expect(s.current().videos[0]).toMatchObject({
    later: false,
    watched: false,
    decision: "do",
    note: "Keep",
    channel_id: "UC0000000000000000000003",
  });
  expect(s.current().playlists.Art).toEqual(beforeOrder);
  const events = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  let active = 0;
  let peak = 0;
  for (const e of events) {
    active += e.event === "start" ? 1 : -1;
    peak = Math.max(peak, active);
    if (e.args) {
      expect(e.args).toContain("--print");
      expect(e.args).toContain("--no-playlist");
      expect(e.args).not.toContain("--dump-single-json");
    }
  }
  expect(peak).toBe(2);
  expect(unresolvedVideos(s.current(), { kind: "all" })).toHaveLength(1);
});

test("first metadata failure stops queued work, keeps IDs and records a private retry status", async () => {
  const s = setup();
  const log = join(s.dir, "calls");
  s.config.ytDlp = executable(
    s.dir,
    `require('node:fs').appendFileSync(${JSON.stringify(log)},'call\\n');console.error('private title must not reach progress');process.exit(1)`,
  );
  const progress: string[] = [];
  const result = await indexMetadata({
    ...s,
    directory: s.dir,
    view: { kind: "all" },
    signal: new AbortController().signal,
    progress: (p) => progress.push(JSON.stringify(p)),
  });
  expect(result.stopped).toBe(true);
  expect(result.failed).toBe(1);
  expect(readFileSync(log, "utf8").trim().split("\n").length).toBeLessThanOrEqual(2);
  expect(s.current().videos).toHaveLength(3);
  expect(s.current().videos.some((v) => v.metadata_unavailable)).toBe(true);
  expect(progress.join("")).not.toContain("private");
});

test("cancellation reaps pending lookups without marking items unavailable or losing saved state", async () => {
  const s = setup();
  s.config.ytDlp = executable(s.dir, "setInterval(()=>{},1000)");
  const controller = new AbortController();
  const pending = indexMetadata({
    ...s,
    directory: s.dir,
    view: { kind: "all" },
    signal: controller.signal,
  });
  await Bun.sleep(50);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(s.current().videos.every((v) => v.later && !v.metadata_checked_at)).toBe(true);
});

test("history appears in Viewed without claiming completion; creators and playlists default collapsed", () => {
  const s = setup();
  const lib = s.current();
  expect(visibleVideos(lib, { kind: "watched" }, "")).toHaveLength(3);
  expect(lib.videos.every((v) => !v.watched)).toBe(true);
  const entries = viewEntries(lib);
  expect(entries.some((e) => e.view?.kind === "channel")).toBe(false);
  expect(entries.some((e) => e.view?.kind === "playlist")).toBe(false);
  expect(entries.some((e) => e.view?.kind === "dismissed")).toBe(false);
  expect(
    viewEntries(lib, { creators: true, playlists: true, archive: true }).some(
      (e) => e.view?.kind === "playlist",
    ),
  ).toBe(true);
});

test("persistence failures abort siblings and are not mislabeled as unavailable metadata", async () => {
  const s = setup();
  s.config.ytDlp = executable(
    s.dir,
    `const id=new URL(process.argv.at(-1)).searchParams.get('v');console.log(JSON.stringify({id,channel_id:'UC0000000000000000000003',title:'Fixture'}))`,
  );
  await expect(
    indexMetadata({
      ...s,
      commit: () => {
        throw new Error("fixture disk failure");
      },
      directory: s.dir,
      view: { kind: "all" },
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("disk failure");
  expect(s.current().videos.every((v) => !v.metadata_unavailable)).toBe(true);
});

test("explicit drain continues finite batches but stops on provider failure without exposing error content", async () => {
  const { drainMetadata } = await import("../src/indexing.js");
  const s = setup();
  s.config.ytDlp = executable(
    s.dir,
    `const id=new URL(process.argv.at(-1)).searchParams.get('v');console.log(JSON.stringify({id,title:'Fixture',channel_id:'UC0000000000000000000003'}))`,
  );
  const batches: number[] = [];
  await drainMetadata(
    {
      ...s,
      directory: s.dir,
      view: { kind: "all" },
      limit: 1,
      signal: new AbortController().signal,
    },
    (r) => batches.push(r.remaining),
  );
  expect(batches).toEqual([2, 1, 0]);
  const failure = setup();
  failure.config.ytDlp = executable(
    failure.dir,
    "console.error('fixture sign in to confirm');process.exit(1)",
  );
  const failed: string[] = [];
  await drainMetadata(
    {
      ...failure,
      directory: failure.dir,
      view: { kind: "all" },
      limit: 1,
      signal: new AbortController().signal,
    },
    (r) => failed.push(JSON.stringify(r)),
  );
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain('"failureKind":"provider"');
  expect(failed[0]).not.toContain("sign in");
});

test("explicit drain skips age-restricted videos without retrying them or changing providers", async () => {
  const { drainMetadata } = await import("../src/indexing.js");
  const s = setup();
  s.config.ytDlp = executable(
    s.dir,
    "console.error('Sign in to confirm your age. This video may be inappropriate for some users.');process.exit(1)",
  );
  const failed: number[] = [];
  await drainMetadata(
    {
      ...s,
      directory: s.dir,
      view: { kind: "all" },
      limit: 1,
      signal: new AbortController().signal,
    },
    (r) => failed.push(r.remaining),
  );
  expect(failed).toEqual([2, 1, 0]);
  expect(s.current().videos.every((v) => v.metadata_unavailable)).toBe(true);
});

test("drain defers identity mismatches without accepting the response or blocking unrelated records", async () => {
  const { drainMetadata } = await import("../src/indexing.js");
  const s = setup();
  s.config.ytDlp = executable(
    s.dir,
    `console.log(JSON.stringify({id:'abcdefghijk',title:'Wrong identity',channel_id:'UC0000000000000000000003'}))`,
  );
  const kinds: string[] = [];
  await drainMetadata(
    {
      ...s,
      directory: s.dir,
      view: { kind: "all" },
      limit: 1,
      signal: new AbortController().signal,
    },
    (r) => kinds.push(r.failureKind!),
  );
  expect(kinds).toEqual(["record", "record", "record"]);
  expect(
    s
      .current()
      .videos.every((v) => v.title === "Unknown title (imported)" && !v.details_fetched_at),
  ).toBe(true);
});
