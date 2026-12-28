import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRuntimeConfig } from "../src/config.js";
import { emptyLibrary, validateLibrary } from "../src/model.js";
import {
  openVideoUrl,
  parseVideoUrl,
  resultVideos,
  retainVideo,
  searchVideos,
} from "../src/search.js";
import { cleanup, executable, fixture, temporary } from "./fixtures.js";

afterEach(cleanup);
const entry = {
  id: "abcdefghijk",
  channel_id: "UC0000000000000000000003",
  title: "Focus music",
  channel: "Music",
  duration: 65.9,
  view_count: 123,
  like_count: 0,
};
const setup = (source: string) => {
  const dir = temporary();
  return {
    dir,
    config: { ...loadRuntimeConfig(join(dir, "absent.toml")), ytDlp: executable(dir, source) },
  };
};

test("URL allowlist canonicalizes supported video links and strips playlist/tracking", () => {
  for (const url of [
    "https://youtu.be/abcdefghijk?t=20",
    "https://www.youtube.com/watch?v=abcdefghijk&list=secret",
    "https://m.youtube.com/shorts/abcdefghijk",
    "https://youtube.com/live/abcdefghijk",
    "https://music.youtube.com/watch?v=abcdefghijk",
    "https://youtube.com/embed/abcdefghijk",
  ]) {
    expect(parseVideoUrl(url)).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  }
  for (const url of [
    "file:///tmp/video",
    "https://youtube.com.evil/watch?v=abcdefghijk",
    "https://youtube.com@evil.test/watch?v=abcdefghijk",
    "https://user@youtube.com/watch?v=abcdefghijk",
    "https://youtube.com:444/watch?v=abcdefghijk",
    "https://youtube.com/playlist?list=abc",
    "https://youtu.be/not-an-id",
    "--exec=evil",
    "https://youtube.com/watch?v=../../evil",
  ])
    expect(() => parseVideoUrl(url)).toThrow();
});

test("search is flat, bounded, ordered, deduplicated and reports missing identities", async () => {
  const dir = temporary();
  const log = join(dir, "argv");
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    ytDlp: executable(
      dir,
      `require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))); console.log(JSON.stringify({entries:${JSON.stringify([entry, entry, { ...entry, id: "12345678901", duration: null }, { id: "bad" }])}}))`,
    ),
  };
  const result = await searchVideos("focus music; $(no shell)", 2, config);
  expect(result.videos.map((video) => video.id)).toEqual(["abcdefghijk", "12345678901"]);
  expect(result.videos[0]!.duration).toBe(65);
  expect(result.videos[0]!.published).toBeNull();
  expect(result.skipped).toBe(1);
  expect(result.hasMore).toBe(false);
  const args = JSON.parse(readFileSync(log, "utf8")) as string[];
  expect(args).toContain("--flat-playlist");
  expect(args).toContain("--ignore-config");
  expect(args[args.indexOf("--extractor-args") + 1]).toBe("youtubetab:approximate_date");
  expect(args.slice(-2)).toEqual(["--", "ytsearch40:focus music; $(no shell)"]);
  expect(args[args.indexOf("--playlist-start") + 1]).toBe("21");
  expect(args[args.indexOf("--playlist-end") + 1]).toBe("40");
  await expect(searchVideos("", 1, config)).rejects.toThrow();
  await expect(searchVideos("x".repeat(301), 1, config)).rejects.toThrow();
  await expect(searchVideos("query", 6, config)).rejects.toThrow();
});

test("explicit next pages stop at 100; malformed responses and failures surface", async () => {
  const { config } = setup(
    `console.log(JSON.stringify({entries:Array.from({length:20},(_,i)=>({...${JSON.stringify(entry)},id:'demo'+String(i).padStart(7,'0')}))}))`,
  );
  expect((await searchVideos("music", 1, config)).hasMore).toBe(true);
  expect((await searchVideos("music", 5, config)).hasMore).toBe(false);
  const bad = setup('console.log(JSON.stringify({entries:"bad"}))');
  await expect(searchVideos("music", 1, bad.config)).rejects.toThrow("Invalid search response");
  const fail = setup('console.error("fixture unavailable");process.exit(1)');
  await expect(searchVideos("music", 1, fail.config)).rejects.toThrow("fixture unavailable");
});

test("URL opening projects a single identity, rejects mismatch, never plays or saves", async () => {
  const { config } = setup(`console.log(JSON.stringify(${JSON.stringify(entry)}))`);
  const video = await openVideoUrl("https://youtu.be/abcdefghijk?list=ignore", config);
  expect(video.id).toBe(entry.id);
  expect(video.view_count).toBe(123);
  expect(video.like_count).toBe(0);
  expect(video.comment_count).toBeNull();
  expect(video.details_fetched_at).toBeGreaterThan(0);
  await expect(openVideoUrl("https://youtu.be/12345678901", config)).rejects.toThrow(
    "mismatched identity",
  );
  const lib = retainVideo(emptyLibrary(), { ...video, later: true });
  validateLibrary(lib);
  expect(lib.channels).toEqual([]);
  expect(lib.videos[0]!.later).toBe(true);
});

test("retaining results preserves current user state, unknown fields, and subscriptions", () => {
  const lib = fixture();
  const video = { ...lib.videos[0]!, later: true, extra: "preserve", discovered_at: 42 };
  lib.videos[0] = video;
  const incoming = { ...video, title: "New title", later: false, discovered_at: 999 };
  const merged = retainVideo(lib, incoming);
  expect(merged.videos).toHaveLength(30);
  expect(merged.videos[0]).toMatchObject({
    title: "New title",
    later: true,
    extra: "preserve",
    discovered_at: 42,
  });
  expect(merged.channels).toEqual(lib.channels);
  expect(resultVideos([incoming], lib)[0]!.later).toBe(true);
});

test("cancelled remote requests are reaped and return no results", async () => {
  const { config } = setup("setInterval(()=>{},1000)");
  const controller = new AbortController();
  const pending = searchVideos("music", 1, config, controller.signal);
  await Bun.sleep(40);
  controller.abort();
  await expect(pending).rejects.toThrow();
});

test("flat search dates and projected URL dates share strict fallbacks with distinct provenance", async () => {
  const dir = temporary();
  const log = join(dir, "calls");
  const entries = [
    { ...entry, timestamp: 1709164801, release_timestamp: 1, upload_date: "20240229" },
    { ...entry, id: "12345678901", timestamp: 0, release_timestamp: 1709164802 },
    { ...entry, id: "12345678902", timestamp: "1709164803", upload_date: "20240229" },
    { ...entry, id: "12345678903", timestamp: -1, upload_date: "20230229" },
  ];
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    ytDlp: executable(
      dir,
      `const fs = require('node:fs'); const args = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+'\\n'); console.log(JSON.stringify(args.includes('--flat-playlist') ? {entries:${JSON.stringify(entries)}} : ${JSON.stringify(entries[0])}));`,
    ),
  };
  const result = await searchVideos("dates", 1, config);
  expect(
    result.videos.map(({ published, published_source }) => ({ published, published_source })),
  ).toEqual([
    { published: 1709164801, published_source: "approximate" },
    { published: 1709164802, published_source: "release_timestamp" },
    { published: 1709164800, published_source: "upload_day" },
    { published: null, published_source: undefined },
  ]);
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("--flat-playlist");
  expect(calls[0]![calls[0]!.indexOf("--extractor-args") + 1]).toBe("youtubetab:approximate_date");
  const opened = await openVideoUrl("https://youtu.be/abcdefghijk", config);
  expect(opened).toMatchObject({ published: 1709164801, published_source: "upload_timestamp" });
  const allCalls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  expect(allCalls).toHaveLength(2);
  expect(allCalls[1]).not.toContain("--flat-playlist");
  const projection = allCalls[1]![allCalls[1]!.indexOf("--print") + 1]!;
  expect(projection).toContain("upload_date");
  expect(projection).toContain("release_timestamp");
});
