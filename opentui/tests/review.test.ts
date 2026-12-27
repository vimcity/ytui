import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRuntimeConfig } from "../src/config.js";
import { emptyLibrary, validateLibrary, visibleVideos } from "../src/model.js";
import { LibraryStore } from "../src/storage.js";
import { runCommand } from "../src/process.js";
import {
  cachedThumbnail,
  exportComments,
  exportTranscript,
  fetchThumbnail,
  mergeRefresh,
  playVideo,
  refreshChannel,
  vttToText,
} from "../src/services.js";

import { cleanup, executable, fixture, temporary } from "./fixtures.js";
afterEach(cleanup);

function config(dir: string) {
  return loadRuntimeConfig(join(dir, "absent.toml"));
}

describe("configuration and schema", () => {
  test("real TOML numbers, themes and overrides work", () => {
    const dir = temporary();
    const path = join(dir, "config.toml");
    writeFileSync(
      path,
      "videos_per_creator = 3\ncomments_limit = 7\ntimeout_seconds = 12\ntheme = 'gruvbox'\n[colors]\naccent = '#ff0044'\n",
    );
    const value = loadRuntimeConfig(path);
    expect([value.videosPerCreator, value.commentsLimit, value.timeoutSeconds]).toEqual([3, 7, 12]);
    expect(value.theme).toBe("gruvbox");
    expect(value.colors.accent).toBe("#ff0044");
    writeFileSync(path, "metadata = 'typo'");
    expect(() => loadRuntimeConfig(path)).toThrow();
    writeFileSync(path, "videos_per_creator = 0");
    expect(() => loadRuntimeConfig(path)).toThrow();
    writeFileSync(path, "[colors]\naccent = 'bad'");
    expect(() => loadRuntimeConfig(path)).toThrow();
  });
  test("corrupt/schema-invalid data is rejected, unsubscribe removes Inbox videos", () => {
    expect(() =>
      validateLibrary({ schema_version: 1, channels: [], videos: [{}], playlists: {} }),
    ).toThrow();
    const library = fixture();
    library.channels = [];
    expect(visibleVideos(library, { kind: "inbox" }, "")).toHaveLength(0);
    expect(visibleVideos(library, { kind: "all" }, "video 00")).toHaveLength(1);
  });
});

describe("durable library", () => {
  test("single-writer lock, private atomic writes, failed update rollback", () => {
    const dir = temporary();
    const store = new LibraryStore(dir);
    try {
      expect(() => new LibraryStore(dir)).toThrow("Another ytui");
      store.update(() => fixture());
      const before = readFileSync(store.path, "utf8");
      for (let i = 0; i < 20; i++)
        store.update((library) => {
          library.videos[i]!.later = true;
          return library;
        });
      expect(
        JSON.parse(readFileSync(store.path, "utf8")).videos.filter(
          (v: { later: boolean }) => v.later,
        ),
      ).toHaveLength(20);
      expect(statSync(store.path).mode & 0o777).toBe(0o600);
      expect(() =>
        store.update((library) => {
          library.schema_version = 999;
          return library;
        }),
      ).toThrow();
      expect(store.current.schema_version).toBe(1);
      expect(before).not.toBe(readFileSync(store.path, "utf8"));
    } finally {
      store.close();
    }
    const again = new LibraryStore(dir);
    expect(again.current.videos).toHaveLength(30);
    again.close();
  });
  test.skipIf(!existsSync(new URL("../../target/release/ytui-legacy-import", import.meta.url)))(
    "OpenTUI lock also excludes the one-time legacy importer",
    () => {
      const dir = temporary();
      const legacy = join(dir, "legacy");
      mkdirSync(legacy);
      writeFileSync(join(legacy, "subscriptions.tsv"), "");
      writeFileSync(join(legacy, "watch-later.tsv"), "");
      const store = new LibraryStore(dir);
      try {
        const result = Bun.spawnSync([
          new URL("../../target/release/ytui-legacy-import", import.meta.url).pathname,
          "--data-dir",
          dir,
          "--legacy-dir",
          legacy,
        ]);
        expect(result.exitCode).not.toBe(0);
        expect(new TextDecoder().decode(result.stderr)).toContain("Another ytui");
      } finally {
        store.close();
      }
    },
  );
  test("corrupt library remains untouched and lock is released on startup error", () => {
    const dir = temporary();
    writeFileSync(join(dir, "library.json"), "broken");
    expect(() => new LibraryStore(dir)).toThrow();
    expect(readFileSync(join(dir, "library.json"), "utf8")).toBe("broken");
    writeFileSync(join(dir, "library.json"), JSON.stringify(emptyLibrary()));
    new LibraryStore(dir).close();
  });
  test("older OpenTUI rows gain Rust-compatible unknown discovery time without a startup write", () => {
    const dir = temporary();
    const library = fixture();
    delete library.videos[0]!.discovered_at;
    const path = join(dir, "library.json");
    const original = JSON.stringify(library);
    writeFileSync(path, original);
    const store = new LibraryStore(dir);
    try {
      expect(store.current.videos[0]!.discovered_at).toBe(0);
      expect(readFileSync(path, "utf8")).toBe(original);
      store.update((current) => current);
      expect(JSON.parse(readFileSync(path, "utf8")).videos[0].discovered_at).toBe(0);
    } finally {
      store.close();
    }
  });
  test("refresh keeps discovery, unknown fields, saved state and rich metadata", () => {
    const library = fixture();
    const first = library.videos[0]!;
    first.later = true;
    first.watched = true;
    first.dismissed = true;
    Object.assign(first, { future_note: "keep me", like_count: 4 });
    const update = {
      ...first,
      discovered_at: 999,
      like_count: null,
      description: null,
      later: false,
      watched: false,
      dismissed: false,
    };
    const merged = mergeRefresh(library, { channel: library.channels[0]!, videos: [update] });
    expect(merged.videos[0]).toMatchObject({
      discovered_at: 100,
      like_count: 4,
      later: true,
      watched: true,
      dismissed: true,
      future_note: "keep me",
    });
    expect(merged.videos[0]!.description).toBe(first.description);
  });
});

describe("commands and providers", () => {
  test("output limits, cancellation and failures reject without hanging", async () => {
    const dir = temporary();
    const loud = executable(dir, "console.log('x'.repeat(10000))");
    await expect(runCommand([loud], { timeoutMs: 2000, outputLimit: 64 })).rejects.toThrow(
      "exceeded",
    );
    const slow = executable(dir, "await Bun.sleep(60000)");
    await expect(runCommand([slow], { timeoutMs: 30 })).rejects.toThrow("timed out");
    const controller = new AbortController();
    const pending = runCommand([slow], { timeoutMs: 2000, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
    const denied = executable(dir, "console.error('fixture denied'); process.exit(7)");
    await expect(runCommand([denied], { timeoutMs: 2000 })).rejects.toThrow("fixture denied");
  });
  test("refresh validates identity, uses canonical ID and respects configured count", async () => {
    const dir = temporary();
    const log = join(dir, "args.json");
    const tool = executable(
      dir,
      `const args = process.argv.slice(2); await Bun.write(${JSON.stringify(log)}, JSON.stringify(args)); console.log(JSON.stringify({channel_id:'UC0000000000000000000001',channel:'Alpha',entries:[{id:'abcdefghijk',title:'New',duration:42}]}))`,
    );
    const cfg = { ...config(dir), ytDlp: tool, metadata: "fast" as const, videosPerCreator: 3 };
    const result = await refreshChannel(fixture().channels[0]!, cfg);
    expect(result.videos).toHaveLength(1);
    const args = JSON.parse(readFileSync(log, "utf8")) as string[];
    expect(args).toContain("--flat-playlist");
    expect(args[args.indexOf("--playlist-end") + 1]).toBe("3");
    expect(args.at(-1)).toBe("https://www.youtube.com/channel/UC0000000000000000000001/videos");
    const wrong = executable(
      dir,
      "console.log(JSON.stringify({channel_id:'UC0000000000000000000002',entries:[]}))",
    );
    await expect(refreshChannel(fixture().channels[0]!, { ...cfg, ytDlp: wrong })).rejects.toThrow(
      "identity",
    );
  });
  test("captions parse timestamp tags/entities and never reuse old cached files", async () => {
    const dir = temporary();
    const vtt =
      "WEBVTT\nKind: captions\nLanguage: en\n\nNOTE Ignore me\nnot speech\n\n00:00:00.000 --> 00:00:02.000\n<00:00:00.020><c>Hello &amp; world</c>\n\n00:00:02.000 --> 00:00:03.000\n123\n";
    expect(vttToText(vtt)).toBe("Hello & world 123");
    const tool = executable(
      dir,
      `const args=process.argv.slice(2); const output=args[args.indexOf('--output')+1].replace('%(ext)s','en.vtt'); await Bun.write(output, ${JSON.stringify(vtt)})`,
    );
    const script = executable(dir, "console.log('Grounded local summary')");
    const video = fixture().videos[0]!;
    const output = await exportTranscript(
      video,
      { ...config(dir), ytDlp: tool, transcriptScript: script },
      dir,
    );
    expect(readFileSync(output, "utf8")).toContain("Hello & world");
    expect(readFileSync(join(dir, `${video.id}-summary.txt`), "utf8")).toContain(
      "Grounded local summary",
    );
    const empty = executable(dir, "process.exit(0)");
    await expect(exportTranscript(video, { ...config(dir), ytDlp: empty }, dir)).rejects.toThrow(
      "No English captions",
    );
  });
  test("comment cap is passed to extractor, sample provenance and multiline body preserved", async () => {
    const dir = temporary();
    const log = join(dir, "comments-args");
    const tool = executable(
      dir,
      `await Bun.write(${JSON.stringify(log)},JSON.stringify(process.argv)); console.log(JSON.stringify({comments:[{author:'Maker',text:'One\\nTwo',like_count:3},{text:'Not exported'}]}))`,
    );
    const path = await exportComments(
      fixture().videos[0]!,
      { ...config(dir), ytDlp: tool, commentsLimit: 1 },
      dir,
    );
    expect(readFileSync(log, "utf8")).toContain("max_comments=1");
    expect(readFileSync(path, "utf8")).toContain("One\nTwo");
    expect(readFileSync(path, "utf8")).not.toContain("Not exported");
    expect(readFileSync(path, "utf8")).toContain("not a representative consensus");
  });
  test("mpv failure is surfaced and configured extractor is passed", async () => {
    const dir = temporary();
    const log = join(dir, "mpv-args");
    const player = executable(
      dir,
      `await Bun.write(${JSON.stringify(log)},JSON.stringify(process.argv)); console.error('fixture player error'); process.exit(4)`,
    );
    const result = await new Promise<string | null>((resolve) => {
      playVideo(
        fixture().videos[0]!,
        { ...config(dir), mpv: player, ytDlp: "/custom/extractor" },
        true,
        resolve,
      );
    });
    expect(result).toContain("fixture player error");
    expect(readFileSync(log, "utf8")).toContain("ytdl_path=/custom/extractor");
    expect(readFileSync(log, "utf8")).toContain("--no-video");
  });
  test("thumbnail modes cache separately; access errors never fail over", async () => {
    const dir = temporary();
    const video = fixture().videos[0]!;
    const cfg = { ...config(dir), thumbnailMode: "url" as const };
    expect(cachedThumbnail(video, cfg, dir)).toBeNull();
    const curl = executable(
      dir,
      "const args=process.argv.slice(2); await Bun.write(args[args.indexOf('--output')+1], 'fixture image bytes')",
    );
    const path = await fetchThumbnail(video, { ...cfg, curl }, dir);
    expect(cachedThumbnail(video, cfg, dir)).toBe(path);
    expect(cachedThumbnail(video, { ...cfg, thumbnailMode: "off" }, dir)).toBeNull();
    expect(cachedThumbnail(video, { ...cfg, thumbnailMode: "dearrow" }, dir)).toBeNull();
    expect(await fetchThumbnail(video, { ...cfg, curl: "/missing" }, dir)).toBe(path);
    const denied = executable(dir, "console.error('fixture http denied'); process.exit(22)");
    await expect(
      fetchThumbnail(video, { ...cfg, curl: denied, thumbnailMode: "dearrow" }, dir),
    ).rejects.toThrow("fixture http denied");
    const empty = executable(
      dir,
      "const args=process.argv.slice(2); await Bun.write(args[args.indexOf('--output')+1], '')",
    );
    const fallback = await fetchThumbnail(
      video,
      { ...cfg, curl: empty, thumbnailMode: "dearrow" },
      dir,
    );
    expect(cachedThumbnail(video, { ...cfg, thumbnailMode: "dearrow" }, dir)).toBe(fallback);
    await expect(
      fetchThumbnail(video, { ...cfg, curl: empty, thumbnailMode: "dearrow" }, temporary()),
    ).rejects.toThrow("returned no image");
  });
});

test("empty DeArrow response falls back once to a separately cached original; reload retries DeArrow", async () => {
  const dir = temporary();
  const video = fixture().videos[0]!;
  const log = join(dir, "calls");
  const curl = executable(
    dir,
    `const a=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},a.at(-1)+'\\n');await Bun.write(a[a.indexOf('--output')+1],a.at(-1).includes('dearrow-thumb')?'':'original fixture bytes')`,
  );
  const cfg = { ...config(dir), curl, thumbnailMode: "dearrow" as const };
  const path = await fetchThumbnail(video, cfg, dir);
  expect(path.endsWith("-dearrow-fallback.img")).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("original fixture bytes");
  expect(cachedThumbnail(video, cfg, dir)).toBe(path);
  expect(await fetchThumbnail(video, { ...cfg, curl: "/missing" }, dir)).toBe(path);
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
  writeFileSync(join(dir, "thumbnails", `${video.id}-dearrow.img`), "stale corrupt image");
  await fetchThumbnail(video, cfg, dir, undefined, true);
  expect(cachedThumbnail(video, cfg, dir)).toBe(path);
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(4);
});

test("caption cues split across lines are rejoined into readable sentences", () => {
  const vtt =
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nThere’s a ton of people posting garbage prompts on social\n\n00:00:02.000 --> 00:00:03.000\nmedia promising that these things are gonna change your codebase.\n\n00:00:03.000 --> 00:00:04.000\n400 lines of text starting with, “You are a world-class\n\n00:00:04.000 --> 00:00:05.000\n10x developer.\n\n00:00:05.000 --> 00:00:06.000\nDo not make mistakes.”\n";
  expect(vttToText(vtt)).toBe(
    "There’s a ton of people posting garbage prompts on social media promising that these things are gonna change your codebase.\n400 lines of text starting with, “You are a world-class 10x developer.\nDo not make mistakes.”",
  );
});

test("caption notes retain actual cue timestamps without inventing missing timing", () => {
  const vtt =
    "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst source line.\n\n00:02.000 --> 00:03.000\nFirst source line.\n\n00:03.000 --> 00:04.000\nSecond source line.\n";
  expect(vttToText(vtt, true)).toBe(
    "[00:01.000] First source line.\n[00:03.000] Second source line.",
  );
  expect(vttToText("Uncaptioned text", true)).toBe("");
});
