import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRuntimeConfig } from "../src/config.js";
import { emptyLibrary, now, type Channel, type Library } from "../src/model.js";
import { refreshCreators, type RefreshProgress } from "../src/refresh.js";
import {
  DETAILS_MAX_AGE_SECONDS,
  fetchVideoDetails,
  mergeRefresh,
  mergeVideoDetails,
  VIDEO_DETAIL_FIELDS,
} from "../src/services.js";
import { LibraryStore } from "../src/storage.js";
import { cleanup, executable, fixture, temporary } from "./fixtures.js";

afterEach(cleanup);
const channels = (count: number): Channel[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `UC${String(index + 1).padStart(22, "0")}`,
    name: `Creator ${index + 1}`,
    url: "unused",
    refreshed_at: 0,
  }));

test("bulk discovery uses three bounded parallel workers, even with rich metadata configured", async () => {
  const dir = temporary();
  const log = join(dir, "workers");
  const tool = executable(
    dir,
    `
const fs=await import('node:fs'); const args=process.argv.slice(2); const id=args.at(-1).split('/channel/')[1].split('/')[0];
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({event:'start', id, flat:args.includes('--flat-playlist')})+'\\n');
if (!args.includes('--flat-playlist')) { console.log('x'.repeat(17*1024*1024)); process.exit(0); }
while (fs.readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').filter(line=>JSON.parse(line).event==='start').length<3) await Bun.sleep(5);
await Bun.sleep(20);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({event:'end',id})+'\\n');
console.log(JSON.stringify({channel_id:id,channel:'Creator',entries:[{id:'demo'+id.slice(-7),title:'Listed upload'}]}));`,
  );
  const config = {
    ...loadRuntimeConfig(join(dir, "absent.toml")),
    ytDlp: tool,
    metadata: "rich" as const,
  };
  let library: Library = { ...emptyLibrary(), channels: channels(6) };
  const snapshots: RefreshProgress[] = [];
  const callbacks = {
    onProgress: (progress: RefreshProgress) => snapshots.push(progress),
    onResult: (result: Awaited<ReturnType<typeof import("../src/services.js").refreshChannel>>) => {
      const known = new Set(library.videos.map((video) => video.id));
      const added = result.videos.filter((video) => !known.has(video.id)).length;
      library = mergeRefresh(library, result);
      return { added, existing: result.videos.length - added };
    },
  };
  const first = await refreshCreators(
    library.channels,
    config,
    new AbortController().signal,
    callbacks,
  );
  expect(first.completed).toBe(6);
  expect(first.newVideos).toBe(6);
  expect(first.existingVideos).toBe(0);
  expect(snapshots.some((progress) => progress.active.length === 3)).toBe(true);
  expect(snapshots.every((progress) => progress.active.length <= 3)).toBe(true);
  let active = 0;
  let peak = 0;
  for (const line of readFileSync(log, "utf8").trim().split("\n")) {
    const event = JSON.parse(line);
    active += event.event === "start" ? 1 : -1;
    peak = Math.max(peak, active);
    if (event.event === "start") expect(event.flat).toBe(true);
  }
  expect(peak).toBe(3);
  expect(active).toBe(0);
  const second = await refreshCreators(
    library.channels,
    config,
    new AbortController().signal,
    callbacks,
  );
  expect(second.newVideos).toBe(0);
  expect(second.existingVideos).toBe(6);
  expect(library.videos).toHaveLength(6);
});

test("first failure stops queued creators and cancels/reaps other workers", async () => {
  const dir = temporary();
  const log = join(dir, "calls");
  const tool = executable(
    dir,
    `const fs=await import('node:fs'); const id=process.argv.at(-1).split('/channel/')[1].split('/')[0]; fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({id,pid:process.pid})+'\\n'); if(id.endsWith('1')) {console.error('fixture denied'); process.exit(7)} await Bun.sleep(60000)`,
  );
  const config = { ...loadRuntimeConfig(join(dir, "absent.toml")), ytDlp: tool };
  await expect(
    refreshCreators(channels(7), config, new AbortController().signal, {
      onResult: () => {
        throw Error("Unexpected result");
      },
      onProgress: () => {},
    }),
  ).rejects.toThrow("fixture denied");
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { id: string; pid: number });
  expect(calls.length).toBeLessThanOrEqual(3);
  for (const call of calls) {
    expect(Number(call.id.slice(-1))).toBeLessThanOrEqual(3);
    expect(() => process.kill(call.pid, 0)).toThrow();
  }
});

test("oversized responses are rejected before commit; existing library bytes remain unchanged", async () => {
  const dir = temporary();
  const log = join(dir, "calls");
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const before = readFileSync(store.path, "utf8");
  const tool = executable(
    dir,
    `const fs=await import('node:fs'); fs.appendFileSync(${JSON.stringify(log)},'called\\n'); console.log('x'.repeat(17*1024*1024))`,
  );
  const config = {
    ...loadRuntimeConfig(join(dir, "absent.toml")),
    ytDlp: tool,
    refreshConcurrency: 1,
  };
  try {
    await expect(
      refreshCreators(store.current.channels, config, new AbortController().signal, {
        onResult: (result) => {
          store.update((current) => mergeRefresh(current, result));
          return { added: 1, existing: 0 };
        },
        onProgress: () => {},
      }),
    ).rejects.toThrow("16 MiB safety limit");
    expect(readFileSync(store.path, "utf8")).toBe(before);
    expect(readFileSync(log, "utf8")).toBe("called\n");
  } finally {
    store.close();
  }
});

test("rich details are projected, cached for 24h, and forced/stale refreshes preserve local flags", async () => {
  const dir = temporary();
  const log = join(dir, "details");
  const video = fixture().videos[0]!;
  const tool = executable(
    dir,
    `const fs=await import('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');console.log(JSON.stringify({id:'${video.id}',channel_id:'${video.channel_id}',title:'Detailed title',description:'Full description',like_count:42,view_count:123,duration:120}))`,
  );
  const config = { ...loadRuntimeConfig(join(dir, "absent.toml")), ytDlp: tool };
  const first = await fetchVideoDetails(video, config);
  expect(first.cached).toBe(false);
  expect(first.video.details_fetched_at).toBeGreaterThan(0);
  expect(first.video.description).toBe("Full description");
  const args = JSON.parse(readFileSync(log, "utf8").trim()) as string[];
  expect(args[args.indexOf("--print") + 1]).toBe(VIDEO_DETAIL_FIELDS);
  expect(args).not.toContain("--dump-single-json");
  expect(VIDEO_DETAIL_FIELDS).not.toContain("formats");
  expect((await fetchVideoDetails(first.video, { ...config, ytDlp: "/must-not-run" })).cached).toBe(
    true,
  );
  const forced = await fetchVideoDetails(first.video, config, undefined, true);
  expect(forced.cached).toBe(false);
  await fetchVideoDetails(
    { ...first.video, details_fetched_at: now() - DETAILS_MAX_AGE_SECONDS - 1 },
    config,
  );
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(3);
  const current = fixture();
  current.videos[0]!.watched = true;
  current.videos[0]!.later = true;
  const merged = mergeVideoDetails(current, first.video);
  expect(merged.videos[0]).toMatchObject({
    watched: true,
    later: true,
    discovered_at: 100,
    description: "Full description",
  });
});

test("refresh_concurrency is configurable but bounded", () => {
  const dir = temporary();
  const path = join(dir, "config.toml");
  writeFileSync(path, "refresh_concurrency = 1\n");
  expect(loadRuntimeConfig(path).refreshConcurrency).toBe(1);
  writeFileSync(path, "refresh_concurrency = 4\n");
  expect(loadRuntimeConfig(path).refreshConcurrency).toBe(4);
  for (const value of [0, 5, 1.5]) {
    writeFileSync(path, `refresh_concurrency = ${value}\n`);
    expect(() => loadRuntimeConfig(path)).toThrow("refresh_concurrency");
  }
});

test("channel dates stay flat and bounded in one process with approximate-date extraction", async () => {
  const dir = temporary();
  const log = join(dir, "calls");
  const channel = channels(1)[0]!;
  const entries = [
    { id: "abcdefghijk", timestamp: 123, release_timestamp: 456, upload_date: "20240229" },
    { id: "12345678901", timestamp: -1, release_timestamp: 456 },
    { id: "12345678902", timestamp: 1.5, upload_date: "20240229" },
    { id: "12345678903", upload_date: "20230229" },
    { id: "12345678904", timestamp: 789 },
  ];
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    videosPerCreator: 4,
    ytDlp: executable(
      dir,
      `require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');console.log(JSON.stringify({channel_id:${JSON.stringify(channel.id)},entries:${JSON.stringify(entries)}}));`,
    ),
  };
  const { refreshChannel } = await import("../src/services.js");
  const result = await refreshChannel(channel, config);
  expect(
    result.videos.map(({ published, published_source }) => ({ published, published_source })),
  ).toEqual([
    { published: 123, published_source: "approximate" },
    { published: 456, published_source: "release_timestamp" },
    { published: 1709164800, published_source: "upload_day" },
    { published: null, published_source: undefined },
  ]);
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("--flat-playlist");
  expect(calls[0]![calls[0]!.indexOf("--playlist-end") + 1]).toBe("4");
  expect(calls[0]![calls[0]!.indexOf("--extractor-args") + 1]).toBe("youtubetab:approximate_date");
});

test("projected details fall back to upload day/release dates and preserve unknown dates through TTL", async () => {
  const dir = temporary();
  const response = join(dir, "response.json");
  const log = join(dir, "calls");
  const video = { ...fixture().videos[0]!, published: null };
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    ytDlp: executable(
      dir,
      `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(log)},'called\\n');console.log(fs.readFileSync(${JSON.stringify(response)},'utf8'));`,
    ),
  };
  const reply = (date: object) =>
    writeFileSync(
      response,
      JSON.stringify({ id: video.id, channel_id: video.channel_id, ...date }),
    );
  expect(VIDEO_DETAIL_FIELDS).toContain("release_timestamp");
  expect(VIDEO_DETAIL_FIELDS).toContain("upload_date");
  reply({ timestamp: "invalid", upload_date: "20240229" });
  const day = await fetchVideoDetails(video, config);
  expect(day.video).toMatchObject({ published: 1709164800, published_source: "upload_day" });
  expect((await fetchVideoDetails(day.video, { ...config, ytDlp: "/must-not-run" })).cached).toBe(
    true,
  );
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  reply({ timestamp: 0, release_timestamp: 1800000000, upload_date: "20240229" });
  const release = await fetchVideoDetails(video, config);
  expect(release.video).toMatchObject({
    published: 1800000000,
    published_source: "release_timestamp",
  });
  reply({ timestamp: 1709164801, upload_date: "20240229" });
  const exact = await fetchVideoDetails(day.video, config, undefined, true);
  expect(exact.video).toMatchObject({
    published: 1709164801,
    published_source: "upload_timestamp",
  });
  reply({ timestamp: -1, release_timestamp: 1.5, upload_date: "20230229" });
  const unknown = await fetchVideoDetails(video, config);
  expect(unknown.video.published).toBeNull();
  expect(unknown.video.published_source).toBeUndefined();
  expect(
    (await fetchVideoDetails(unknown.video, { ...config, ytDlp: "/must-not-run" })).cached,
  ).toBe(true);
  const preserved = await fetchVideoDetails(exact.video, config, undefined, true);
  expect(preserved.video).toMatchObject({
    published: 1709164801,
    published_source: "upload_timestamp",
  });
  reply({ timestamp: 0, upload_date: "20240229" });
  const noDowngrade = await fetchVideoDetails(exact.video, config, undefined, true);
  expect(noDowngrade.video).toMatchObject({
    published: 1709164801,
    published_source: "upload_timestamp",
  });
});
