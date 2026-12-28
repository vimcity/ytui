import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { ImageRenderable, type Renderable, RGBA } from "@opentui/core";
import { act } from "react";
import { join } from "node:path";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { App } from "../src/App.js";
import { SEARCH_ROW_HEIGHT, SearchRow } from "../src/SearchRow.js";
import { LibraryStore } from "../src/storage.js";
import { loadRuntimeConfig, type RuntimeConfig } from "../src/config.js";
import { cleanup, executable, fixture, temporary } from "./fixtures.js";
import { mergeRefresh } from "../src/services.js";
import { runNoteWorker } from "../src/noteWorker.js";
import { extractVideo, saveTranscriptNote } from "../src/extract.js";
import { colors } from "../src/theme.js";

const fixtureWorker = (directory: string, config: RuntimeConfig) => () => {
  void runNoteWorker(directory, (video, kind, signal) =>
    kind === "summary"
      ? extractVideo(video, config, directory, null, signal)
      : saveTranscriptNote(video, config, directory, signal),
  );
};

afterEach(cleanup);

async function until(predicate: () => boolean, flush: () => Promise<void>) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await flush();
  }
  throw new Error("Timed out waiting for fixture job");
}

async function setup(width = 140, height = 36) {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const config: RuntimeConfig = {
    ...loadRuntimeConfig(join(dir, "absent.toml")),
    metadata: "fast",
    mpv: "/usr/bin/false",
    notesDirectory: join(dir, "notes"),
  };
  const ui = await testRender(
    <App
      store={store}
      config={config}
      directory={dir}
      onStartNoteWorker={fixtureWorker(dir, config)}
      onQuit={async () => {}}
    />,
    { width, height },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(20);
      await ui.flush();
    });
  };
  const key = async (name: string, shift = false, ctrl = false) => {
    await act(async () => {
      ui.mockInput.pressKey(name.length > 1 ? name.toUpperCase() : name, { shift, ctrl });
      await Bun.sleep(name === "escape" ? 160 : 15);
    });
    await ui.flush();
  };
  await flush();
  return {
    ui,
    store,
    dir,
    config,
    key,
    flush,
    close: () => {
      act(() => ui.renderer.destroy());
      store.close();
    },
  };
}

test("sidebar j stays on Watch Later after repaint/mutation (bounce regression)", async () => {
  const test = await setup();
  try {
    expect(test.ui.captureCharFrame()).toContain("▎ Inbox");
    await test.key("j");
    await test.flush();
    expect(test.ui.captureCharFrame()).toContain("▎ Watch Later");
    expect(test.ui.captureCharFrame()).not.toContain("▎ Inbox");
    await test.key("return");
    expect(test.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(test.ui.captureCharFrame()).toContain("Watch Later is empty");
    expect(test.ui.captureCharFrame()).not.toContain("Enter  play");
    await test.key("1");
    await test.key("s");
    expect(test.store.current.videos[0]!.later).toBe(true);
  } finally {
    test.close();
  }
});

test("removing a saved video and unfollowing a creator require Enter confirmation", async () => {
  const test = await setup();
  try {
    await test.key("s");
    await test.key("2");
    await test.key("d");
    expect(test.ui.captureCharFrame()).toContain("Remove “Video 00” from Watch Later?");
    await test.key("escape");
    expect(test.store.current.videos[0]!.later).toBe(true);
    await test.key("backspace");
    await test.key("return");
    expect(test.store.current.videos[0]!.later).toBe(false);

    await test.key("1");
    await test.key("f");
    expect(test.ui.captureCharFrame()).toContain("Unfollow Alpha?");
    await test.key("return");
    expect(test.store.current.channels.some((channel) => channel.name === "Alpha")).toBe(false);
    expect(test.store.current.videos).toHaveLength(30);
  } finally {
    test.close();
  }
});

test("narrow layout displays a navigable video list; selection remains visible at end", async () => {
  const test = await setup(80, 28);
  try {
    await test.key("return");
    expect(test.ui.captureCharFrame()).toContain("Video 00");
    await test.key("end");
    expect(test.ui.captureCharFrame()).toContain("▎ Video 29");
    await test.key("home");
    expect(test.ui.captureCharFrame()).toContain("▎ Video 00");
    await test.key("tab");
    expect(test.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
  } finally {
    test.close();
  }
});

test("local filter accepts text without q quitting and Esc clears it", async () => {
  const test = await setup();
  try {
    await test.key("return");
    await test.key("/");
    await act(async () => {
      await test.ui.mockInput.typeText("Video 29");
    });
    await test.flush();
    await test.key("return");
    expect(test.ui.captureCharFrame()).toContain("Video 29");
    expect(test.ui.captureCharFrame()).not.toContain("Video 00");
    await test.key("escape");
    expect(test.ui.captureCharFrame()).toContain("Video 00");
  } finally {
    test.close();
  }
});

test("r uses highlighted creator, refresh is persisted, and Shift-R reaches both creators", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "calls");
    test.config.ytDlp = executable(
      test.dir,
      `const args=process.argv.slice(2); const id=args.at(-1).match(/channel\\/(UC[^/]+)/)[1]; const fs=await import('node:fs'); fs.appendFileSync(${JSON.stringify(log)},id+'\\n'); console.log(JSON.stringify({channel_id:id,channel:'Fixture creator',entries:[{id:'abcdefghijk',title:'Fetched fixture'}]}))`,
    );
    for (let i = 0; i < 7; i++) await test.key("j");
    await test.key("return");
    await test.key("j");
    await test.key("r");
    await until(() => test.store.current.channels[0]!.refreshed_at > 0, test.flush);
    await test.flush();
    expect(test.store.current.videos.some((video) => video.title === "Fetched fixture")).toBe(true);
    expect(test.ui.captureCharFrame()).toContain("▎   Fixture creator");
    expect(JSON.parse(readFileSync(test.store.path, "utf8")).videos).toHaveLength(31);
    await test.key("r", true);
    await until(() => test.store.current.channels[1]!.refreshed_at > 0, test.flush);
    await test.flush();
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(3);
  } finally {
    test.close();
  }
});

test("startup never invokes network tools, including with thumbnails configured", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const configPath = join(dir, "config.toml");
  writeFileSync(configPath, "thumbnail_mode = 'url'\ncurl = '/never-run'\nyt_dlp = '/never-run'\n");
  const ui = await testRender(
    <App
      store={store}
      config={loadRuntimeConfig(configPath)}
      directory={dir}
      onQuit={async () => {}}
    />,
    { width: 140, height: 36 },
  );
  try {
    await act(async () => {
      await Bun.sleep(80);
    });
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Thumbnail not cached · i: download");
  } finally {
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("rapid j/Enter input uses the latest cursor instead of a stale React closure", async () => {
  const test = await setup();
  try {
    await act(async () => {
      await test.ui.mockInput.pressKeys([
        "j",
        "j",
        "j",
        "j",
        "j",
        "j",
        "j",
        "RETURN",
        "j",
        "RETURN",
      ]);
    });
    await test.flush();
    expect(test.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(test.ui.captureCharFrame()).toContain("Alpha · 30");
  } finally {
    test.close();
  }
});

test("Escape cancels parallel refresh workers and busy guard rejects duplicate jobs", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "slow-calls");
    test.config.ytDlp = executable(
      test.dir,
      `const fs=await import('node:fs'); fs.appendFileSync(${JSON.stringify(log)},String(process.pid)+'\\n'); await Bun.sleep(60000)`,
    );
    await act(async () => {
      test.ui.mockInput.pressKey("r", { shift: true });
      test.ui.mockInput.pressKey("r", { shift: true });
    });
    await test.flush();
    await until(() => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").length === 2;
      } catch {
        return false;
      }
    }, test.flush);
    const pids = readFileSync(log, "utf8").trim().split("\n").map(Number);
    await test.key("escape");
    await test.flush();
    expect(test.ui.captureCharFrame()).toContain("Job cancelled");
    expect(test.store.current.channels.every((channel) => channel.refreshed_at === 0)).toBe(true);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    test.close();
  }
});

test("m uses cached projected details, Shift-M forces re-fetch, and local flags survive", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "detail-calls");
    test.config.ytDlp = executable(
      test.dir,
      `const fs=await import('node:fs'); fs.appendFileSync(${JSON.stringify(log)},'call\\n'); console.log(JSON.stringify({id:'demo0000000',channel_id:'UC0000000000000000000001',description:'Detailed description',like_count:88}))`,
    );
    await test.key("return");
    await test.key("s");
    await test.key("m");
    await until(() => Boolean(test.store.current.videos[0]!.details_fetched_at), test.flush);
    await test.flush();
    expect(test.store.current.videos[0]!.later).toBe(true);
    expect(test.ui.captureCharFrame()).toContain("Detailed description");
    await test.key("m");
    await test.flush();
    expect(readFileSync(log, "utf8")).toBe("call\n");
    await test.key("m", true);
    await until(() => readFileSync(log, "utf8").trim().split("\n").length === 2, test.flush);
    await test.flush();
  } finally {
    test.close();
  }
});

test("rich single-creator refresh resolves only one video after lightweight discovery", async () => {
  const test = await setup();
  try {
    test.config.metadata = "rich";
    const log = join(test.dir, "single-refresh");
    test.config.ytDlp = executable(
      test.dir,
      `const fs=await import('node:fs');const args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n'); if(args.includes('--flat-playlist')) console.log(JSON.stringify({channel_id:'UC0000000000000000000001',channel:'Alpha',entries:[{id:'demo0000000',title:'Listed fixture'}]})); else console.log(JSON.stringify({id:'demo0000000',channel_id:'UC0000000000000000000001',description:'Selected detail'}))`,
    );
    for (let i = 0; i < 7; i++) await test.key("j");
    await test.key("return");
    await test.key("j");
    await test.key("r");
    await until(() => Boolean(test.store.current.videos[0]!.details_fetched_at), test.flush);
    await test.flush();
    const calls = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("--flat-playlist");
    expect(calls[1]).toContain("--print");
    await test.key("r");
    await until(() => test.ui.captureCharFrame().includes("details cached"), test.flush);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(3);
  } finally {
    test.close();
  }
});

test("YouTube search submits explicitly, keeps results temporary, saves without subscribing, and pages explicitly", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "search-calls");
    test.config.ytDlp = executable(
      test.dir,
      `const args=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');const page=args.at(-1).startsWith('ytsearch40:')?2:1;console.log(JSON.stringify({entries:Array.from({length:20},(_,i)=>({id:'srch'+String(page*100+i).padStart(7,'0'),channel_id:'UC0000000000000000000003',channel:'Remote creator',title:'Focus music '+page+' '+i}))}))`,
    );
    const before = readFileSync(test.store.path, "utf8");
    await test.key("f", false, true);
    await act(async () => {
      await test.ui.mockInput.typeText("quiet focus");
    });
    await test.flush();
    expect(() => readFileSync(log)).toThrow();
    await test.key("return");
    await until(() => test.ui.captureCharFrame().includes("Focus music 1 0"), test.flush);
    expect(test.ui.captureCharFrame()).toContain("▎ Focus music 1 0");
    expect(readFileSync(test.store.path, "utf8")).toBe(before);
    expect(test.store.current.channels).toHaveLength(2);
    await test.key("s");
    expect(test.store.current.videos.find((video) => video.id === "srch0000100")?.later).toBe(true);
    expect(test.store.current.channels).toHaveLength(2);
    await test.key("n");
    await until(() => test.ui.captureCharFrame().includes("Focus music 2 0"), test.flush);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
    await test.key("f");
    expect(test.store.current.channels.at(-1)?.name).toBe("Remote creator");
    expect(test.store.current.videos.some((video) => video.id === "srch0000200")).toBe(false);
    await test.key("f");
    expect(test.ui.captureCharFrame()).toContain("Unfollow Remote creator?");
    await test.key("escape");
    await test.key("2");
    expect(test.ui.captureCharFrame()).toContain("Focus music 1 0");
    expect(test.ui.captureCharFrame()).not.toContain("Focus music 2 0");
    await test.key("1");
    expect(test.ui.captureCharFrame()).not.toContain("Focus music 1 0");
  } finally {
    test.close();
  }
});

test("URL input opens a temporary preview in a narrow terminal; Esc and failures preserve it", async () => {
  const test = await setup(80, 28);
  try {
    const log = join(test.dir, "url-calls");
    test.config.ytDlp = executable(
      test.dir,
      `require('node:fs').appendFileSync(${JSON.stringify(log)},'call\\n');console.log(JSON.stringify({id:'abcdefghijk',channel_id:'UC0000000000000000000003',title:'Linked video',channel:'Remote creator'}))`,
    );
    const before = readFileSync(test.store.path, "utf8");
    await test.key("o");
    await act(async () => {
      await test.ui.mockInput.typeText("https://youtu.be/abcdefghijk");
    });
    await test.flush();
    await test.key("return");
    await until(() => test.ui.captureCharFrame().includes("Linked video"), test.flush);
    expect(test.ui.captureCharFrame()).toContain("▎ Linked video");
    expect(readFileSync(test.store.path, "utf8")).toBe(before);
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("cancel this");
    });
    await test.flush();
    await test.key("escape");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    test.config.ytDlp = executable(
      test.dir,
      'console.error("offline fixture failure");process.exit(1)',
    );
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("fail");
    });
    await test.flush();
    await test.key("return");
    await until(() => test.ui.captureCharFrame().includes("offline fixture failure"), test.flush);
    expect(test.ui.captureCharFrame()).toContain("▎ Linked video");
    expect(readFileSync(test.store.path, "utf8")).toBe(before);
  } finally {
    test.close();
  }
});

test("remote search busy guard and Escape cancel without changing the library or previous results", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "slow-search");
    test.config.ytDlp = executable(
      test.dir,
      `require('node:fs').appendFileSync(${JSON.stringify(log)},'start\\n');setInterval(()=>{},1000)`,
    );
    const before = readFileSync(test.store.path, "utf8");
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("music");
    });
    await test.flush();
    await test.key("return");
    await until(() => {
      try {
        return readFileSync(log, "utf8").includes("start");
      } catch {
        return false;
      }
    }, test.flush);
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("another");
    });
    await test.flush();
    await test.key("return");
    expect(test.ui.captureCharFrame()).toContain("A job is running");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    await test.key("escape"); // close the second input before cancelling the running job
    await test.key("escape");
    await until(() => test.ui.captureCharFrame().includes("Job cancelled"), test.flush);
    expect(readFileSync(test.store.path, "utf8")).toBe(before);
    expect(test.ui.captureCharFrame()).toContain("Video 00");
  } finally {
    test.close();
  }
});

const hasThumbnailPixels = (ui: Awaited<ReturnType<typeof testRender>>) =>
  ui
    .captureSpans()
    .lines.some((line) =>
      line.spans.some((span) =>
        [span.fg, span.bg].some((color) => color.toInts().slice(0, 3).join(",") === "255,136,34"),
      ),
    );
const thumbnailPng =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAAAFElEQVR4nGP436FEEmIY1TAoNAAAc2PvEfXBziwAAAAASUVORK5CYII=";

const thumbnailNodes = (ui: Awaited<ReturnType<typeof testRender>>) => {
  const images: ImageRenderable[] = [];
  const visit = (node: Renderable) => {
    if (node instanceof ImageRenderable) images.push(node);
    for (const child of node.getChildren()) visit(child);
  };
  visit(ui.renderer.root);
  return images;
};

async function helpHidesThumbnails(
  ui: Awaited<ReturnType<typeof testRender>>,
  key: (name: string) => Promise<void>,
  flush: () => Promise<void>,
) {
  const ids = thumbnailNodes(ui)
    .map((image) => image.id)
    .sort();
  expect(ids.length).toBeGreaterThan(0);
  await key("?");
  expect(ui.captureCharFrame()).toContain("Keyboard shortcuts");
  expect(thumbnailNodes(ui)).toEqual([]);
  await key("escape");
  await until(() => thumbnailNodes(ui).length === ids.length, flush);
  expect(ui.renderer.root.findDescendantById("help-modal")).toBeUndefined();
  expect(
    thumbnailNodes(ui)
      .map((image) => image.id)
      .sort(),
  ).toEqual(ids);
}

for (const width of [140, 80])
  test(`search thumbnails at ${width} columns hide during help and restore without fetching or saving`, async () => {
    const test = await setup(width, 28);
    try {
      const log = join(test.dir, "thumbnail-calls");
      test.config.thumbnailMode = "url";
      test.config.imageProtocol = "blocks";
      test.config.curl = executable(
        test.dir,
        `const args=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},args.at(-1)+'\\n');await Bun.write(args[args.indexOf('--output')+1],Buffer.from(${JSON.stringify(thumbnailPng)},'base64'))`,
      );
      test.config.ytDlp = executable(
        test.dir,
        `const next=process.argv.at(-1).startsWith('ytsearch40:');console.log(JSON.stringify({entries:Array.from({length:20},(_,i)=>({id:next?'page'+String(i).padStart(7,'0'):i===0?'abcdefghijk':i===1?'lmnopqrstuv':'rest'+String(i).padStart(7,'0'),channel_id:'UC0000000000000000000003',channel:'Music'})).map((v)=>({...v,title:'Music '+v.id}))}))`,
      );
      const before = readFileSync(test.store.path, "utf8");
      await test.key("f", true);
      await act(async () => {
        await test.ui.mockInput.typeText("focus music");
      });
      await test.flush();
      await test.key("return");
      await until(() => hasThumbnailPixels(test.ui), test.flush);
      const image = test.ui.renderer.root.findDescendantById("result-image-abcdefghijk");
      expect(image?.height).toBeGreaterThanOrEqual(3);
      expect(test.ui.captureCharFrame()).toContain("Music abcdefghijk");
      expect(test.ui.captureCharFrame()).not.toContain("Loading thumbnail");
      await until(
        () => Boolean(test.ui.renderer.root.findDescendantById("result-image-rest0000004")),
        test.flush,
      );
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
        "https://i.ytimg.com/vi/lmnopqrstuv/hqdefault.jpg",
        "https://i.ytimg.com/vi/rest0000002/hqdefault.jpg",
        "https://i.ytimg.com/vi/rest0000003/hqdefault.jpg",
        "https://i.ytimg.com/vi/rest0000004/hqdefault.jpg",
      ]);
      expect(image?.width).toBe(16);
      expect(image?.height).toBe(SEARCH_ROW_HEIGHT);
      expect(test.ui.renderer.root.findDescendantById("search-video-rest0000004")?.height).toBe(
        SEARCH_ROW_HEIGHT,
      );
      expect(test.ui.renderer.root.findDescendantById("search-video-rest0000005")).toBeUndefined();
      const thumbnailCalls = readFileSync(log, "utf8");
      const thumbnailConfig = { ...test.config };
      await helpHidesThumbnails(test.ui, test.key, test.flush);
      expect(test.config).toEqual(thumbnailConfig);
      expect(readFileSync(log, "utf8")).toBe(thumbnailCalls);
      expect(readFileSync(test.store.path, "utf8")).toBe(before);
      await test.key("j");
      await until(() => {
        try {
          return readFileSync(log, "utf8").includes("lmnopqrstuv");
        } catch {
          return false;
        }
      }, test.flush);
      await until(() => hasThumbnailPixels(test.ui), test.flush);
      expect(test.ui.captureCharFrame()).toContain("▎ Music lmnopqrstuv");
      await test.key("k");
      await test.flush();
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(5);
      await test.key("n");
      await until(
        () =>
          test.ui.captureCharFrame().includes("Music page0000000") && hasThumbnailPixels(test.ui),
        test.flush,
      );
      await until(
        () => Boolean(test.ui.renderer.root.findDescendantById("result-image-page0000004")),
        test.flush,
      );
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(10);
      const failedImage = test.ui.renderer.root.findDescendantById(
        "result-image-page0000000",
      ) as ImageRenderable;
      await act(async () => failedImage.onError?.(new Error("fixture decode failure")));
      await test.flush();
      expect(test.ui.captureCharFrame()).toContain("unavailable");
      expect(test.ui.captureCharFrame()).toContain("i retries");
      const callsBeforeHelp = readFileSync(log, "utf8");
      await helpHidesThumbnails(test.ui, test.key, test.flush);
      expect(test.ui.renderer.root.findDescendantById("result-image-page0000000")).toBeUndefined();
      expect(test.ui.captureCharFrame()).toContain("unavailable");
      expect(test.ui.captureCharFrame()).toContain("i retries");
      expect(readFileSync(log, "utf8")).toBe(callsBeforeHelp);
      expect(readFileSync(test.store.path, "utf8")).toBe(before);
    } finally {
      test.close();
    }
  });

test("thumbnail failures are visible on URL previews without provider fallback; i retries", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "thumbnail-failures");
    test.config.thumbnailMode = "dearrow";
    test.config.imageProtocol = "blocks";
    test.config.curl = executable(
      test.dir,
      `require('node:fs').appendFileSync(${JSON.stringify(log)},process.argv.at(-1)+'\\n');console.error('image unavailable');process.exit(22)`,
    );
    test.config.ytDlp = executable(
      test.dir,
      "console.log(JSON.stringify({id:'abcdefghijk',channel_id:'UC0000000000000000000003',title:'Linked video',channel:'Music'}))",
    );
    await test.key("o");
    await act(async () => {
      await test.ui.mockInput.typeText("https://youtu.be/abcdefghijk");
    });
    await test.flush();
    await test.key("return");
    await until(() => test.ui.captureCharFrame().includes("i: retry thumbnail"), test.flush);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      "https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=abcdefghijk",
    ]);
    test.config.curl = executable(
      test.dir,
      `const args=process.argv.slice(2);await Bun.write(args[args.indexOf('--output')+1],Buffer.from(${JSON.stringify(thumbnailPng)},'base64'))`,
    );
    await test.key("i");
    await until(() => hasThumbnailPixels(test.ui), test.flush);
    expect(test.ui.captureCharFrame()).not.toContain("i: retry thumbnail");
  } finally {
    test.close();
  }
});

test("leaving search aborts and reaps thumbnail work; navigation replaces rather than fans out requests", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "thumbnail-pids");
    test.config.thumbnailMode = "url";
    test.config.curl = executable(
      test.dir,
      `require('node:fs').appendFileSync(${JSON.stringify(log)},process.pid+'\\n');setInterval(()=>{},1000)`,
    );
    test.config.ytDlp = executable(
      test.dir,
      `console.log(JSON.stringify({entries:['abcdefghijk','lmnopqrstuv'].map(id=>({id,channel_id:'UC0000000000000000000003',title:'Music '+id}))}))`,
    );
    const pids = () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").map(Number);
      } catch {
        return [];
      }
    };
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("music");
    });
    await test.flush();
    await test.key("return");
    await until(() => pids().length === 1, test.flush);
    await test.key("j");
    await until(() => pids().length === 2, test.flush);
    expect(() => process.kill(pids()[0]!, 0)).toThrow();
    await test.key("escape");
    await until(() => test.ui.captureCharFrame().includes("Thumbnail cancelled"), test.flush);
    expect(() => process.kill(pids()[1]!, 0)).toThrow();
    await test.key("k");
    await until(() => pids().length === 3, test.flush);
    await test.key("1");
    await test.flush();
    expect(() => process.kill(pids()[2]!, 0)).toThrow();
    expect(test.store.current.videos).toHaveLength(30);
  } finally {
    test.close();
  }
});

test("search respects thumbnail_mode off", async () => {
  const test = await setup();
  try {
    const log = join(test.dir, "disabled-thumbnails");
    test.config.curl = executable(
      test.dir,
      `await Bun.write(${JSON.stringify(log)},'unexpected');process.exit(1)`,
    );
    test.config.ytDlp = executable(
      test.dir,
      `console.log(JSON.stringify({entries:[{id:'abcdefghijk',channel_id:'UC0000000000000000000003',title:'Music'}]}))`,
    );
    await test.key("f", true);
    await act(async () => {
      await test.ui.mockInput.typeText("music");
    });
    await test.flush();
    await test.key("return");
    await until(() => test.ui.captureCharFrame().includes("▎ Music"), test.flush);
    await test.flush();
    expect(test.ui.captureCharFrame()).toContain("Thumbnails disabled in config");
    expect(() => readFileSync(log)).toThrow();
  } finally {
    test.close();
  }
});

test("small screens devote the body to focus; reverse Tab and Esc preserve the cursor", async () => {
  const t = await setup(50, 16);
  try {
    expect(t.ui.captureCharFrame()).toContain("Enter  play");
    expect(t.ui.captureCharFrame()).toContain("?  help");
    expect(t.ui.captureCharFrame()).toContain("q  quit");
    await t.key("return");
    await t.key("j");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
    expect(t.ui.captureCharFrame()).not.toContain("Details ─");
    await t.key("tab");
    expect(t.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
    expect(t.ui.captureCharFrame()).not.toContain("? views");
    await t.key("tab", true);
    expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
    await act(async () => {
      t.ui.resize(48, 15);
      await Bun.sleep(80);
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("Resize");
    await t.key("d");
    expect(t.store.current.videos.every((v) => !v.dismissed)).toBe(true);
  } finally {
    t.close();
  }
});

test("i repairs an undecodable cached thumbnail without changing providers", async () => {
  const t = await setup();
  try {
    t.config.thumbnailMode = "dearrow";
    t.config.imageProtocol = "blocks";
    const dir = join(t.dir, "thumbnails");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "demo0000000-dearrow.img"), "not an image");
    const log = join(t.dir, "image-request");
    t.config.curl = executable(
      t.dir,
      `const args=process.argv.slice(2);await Bun.write(${JSON.stringify(log)}, args.at(-1));await Bun.write(args[args.indexOf('--output')+1],Buffer.from(${JSON.stringify(thumbnailPng)},'base64'))`,
    );
    await t.key("return");
    await until(() => t.ui.captureCharFrame().includes("i: reload image"), t.flush);
    await t.key("i");
    await until(() => hasThumbnailPixels(t.ui), t.flush);
    expect(readFileSync(log, "utf8")).toBe(
      "https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=demo0000000",
    );
  } finally {
    t.close();
  }
});

test("search history is stored locally and recalled with up/down", async () => {
  const t = await setup();
  try {
    t.config.ytDlp = executable(t.dir, "console.log(JSON.stringify({entries:[]}))");
    await t.key("f", true);
    await act(async () => {
      await t.ui.mockInput.typeText("focus music");
    });
    await t.flush();
    await t.key("return");
    await until(
      () =>
        t.ui.captureCharFrame().includes("0 results") ||
        t.ui.captureCharFrame().includes("results"),
      t.flush,
    );
    await t.key("f", true);
    await t.key("up");
    expect(t.ui.captureCharFrame()).toContain("focus music");
    await t.key("escape");
    const history = JSON.parse(readFileSync(join(t.dir, "search-history.json"), "utf8")) as {
      queries: string[];
    };
    expect(history.queries).toEqual(["focus music"]);
    // A second query is recalled by substring filtering.
    await t.key("f", true);
    await act(async () => {
      await t.ui.mockInput.typeText("focus music");
    });
    await t.flush();
    await t.key("return");
    await until(() => t.ui.captureCharFrame().includes("results"), t.flush);
    await t.key("f", true);
    await t.key("up");
    expect(t.ui.captureCharFrame()).toContain("focus music");
  } finally {
    t.close();
  }
});

test("decision cycling is removed without losing existing labels", async () => {
  const t = await setup();
  try {
    t.store.update((lib) => ({
      ...lib,
      videos: lib.videos.map((v, i) => (i === 0 ? { ...v, decision: "do", note: "keep" } : v)),
    }));
    await t.key("return");
    await t.key("e");
    expect(t.store.current.videos[0]!.decision).toBe("do");
    expect(t.store.current.videos[0]!.note).toBe("keep");
    const merged = mergeRefresh(t.store.current, {
      channel: t.store.current.channels[0]!,
      videos: [{ ...t.store.current.videos[0]!, title: "New", decision: null, note: null }],
    });
    expect(merged.videos[0]!.decision).toBe("do");
  } finally {
    t.close();
  }
});

test("playlist commands edit membership/order without saving unrelated search selections", async () => {
  const t = await setup();
  try {
    await t.key("return");
    const command = async (text: string) => {
      await t.key("p");
      await act(async () => {
        await t.ui.mockInput.typeText(text);
      });
      await t.flush();
      await t.key("return");
    };
    await command("new Art");
    expect(t.store.current.playlists.Art).toEqual([]);
    await command("add Art");
    expect(t.store.current.playlists.Art).toEqual(["demo0000000"]);
    await t.key("j");
    await command("add Art");
    await command("up Art");
    expect(t.store.current.playlists.Art).toEqual(["demo0000001", "demo0000000"]);
    await command("rename Art => Drawing");
    expect(t.store.current.playlists.Drawing).toHaveLength(2);
    await command("delete Drawing");
    expect(t.store.current.playlists.Drawing).toBeUndefined();
    expect(t.store.current.videos).toHaveLength(30);
    t.config.ytDlp = executable(
      t.dir,
      `console.log(JSON.stringify({entries:[{id:'abcdefghijk',channel_id:'UC0000000000000000000003',title:'Temporary result'}]}))`,
    );
    await t.key("f", true);
    await act(async () => {
      await t.ui.mockInput.typeText("topic");
    });
    await t.flush();
    await t.key("return");
    await until(() => t.ui.captureCharFrame().includes("Temporary result"), t.flush);
    await command("new Remote");
    expect(t.store.current.videos).toHaveLength(30);
    await command("add Remote");
    expect(t.store.current.playlists.Remote).toEqual(["abcdefghijk"]);
    expect(t.store.current.videos).toHaveLength(31);
  } finally {
    t.close();
  }
});

test("explicit download commits only on success and summary saves a note without stealing focus", async () => {
  const t = await setup();
  try {
    t.config.ytDlp = executable(
      t.dir,
      `const a=process.argv.slice(2);await Bun.write(a[a.indexOf('--output')+1].replace('%(ext)s','mp4'),'fixture media')`,
    );
    await t.key("return");
    await t.key("b");
    await until(() => Boolean(t.store.current.videos[0]!.download), t.flush);
    await until(() => t.ui.captureCharFrame().includes("Downloaded video"), t.flush);
    expect(t.store.current.videos[0]!.watched).toBe(false);
    t.config.ai = { endpoint: "http://127.0.0.1:1234/v1", model: "fixture", allowRemote: false };
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(t.dir, "transcripts"));
    writeFileSync(join(t.dir, "transcripts/demo0000000.txt"), "Source fact.");
    t.config.curl = executable(
      t.dir,
      `console.log(JSON.stringify({choices:[{message:{content:'A source fact [L1].'}}]}))`,
    );
    const before = readFileSync(t.store.path, "utf8");
    await t.key("z");
    await until(() => t.ui.captureCharFrame().includes("1 saved"), t.flush);
    expect(t.ui.captureCharFrame()).not.toContain("Draft notes");
    expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(readFileSync(t.store.path, "utf8")).toBe(before);
  } finally {
    t.close();
  }
});

for (const width of [50, 80, 140])
  test(`shortcuts are a centered modal at ${width} columns, with grouped keys and separate diagnostics`, async () => {
    const t = await setup(width, 28);
    try {
      if (width >= 120) await t.key("return");
      await t.key("j");
      const before = readFileSync(t.store.path, "utf8");
      await t.key("?");
      const modal = t.ui.renderer.root.findDescendantById("help-modal")!;
      expect(modal).toBeDefined();
      expect(modal.width).toBeLessThan(width);
      expect(modal.height).toBeLessThan(28);
      expect(t.ui.captureCharFrame()).toContain("Keyboard shortcuts");
      expect(t.ui.captureCharFrame()).toContain("Move around");
      expect(t.ui.captureCharFrame()).toContain("ytui");
      await t.key("end");
      expect(t.ui.captureCharFrame()).toContain("Images");
      await t.key("!");
      expect(t.ui.captureCharFrame()).toContain("Last status / error");
      expect(t.ui.captureCharFrame()).toContain("No refresh requested");
      await t.key("!");
      await t.key("p"); // no underlying playlist action through modal
      expect(t.ui.captureCharFrame()).toContain("Keyboard shortcuts");
      await t.key("escape");
      expect(t.ui.renderer.root.findDescendantById("help-modal")).toBeUndefined();
      expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
      expect(readFileSync(t.store.path, "utf8")).toBe(before);
    } finally {
      t.close();
    }
  });

test("slash searches shortcut keys/actions inside the modal without filtering the library or firing actions", async () => {
  const t = await setup(80, 28);
  try {
    await t.key("return");
    await t.key("j");
    await t.key("?");
    await t.key("/");
    expect(t.ui.renderer.root.findDescendantById("help-search")).toBeDefined();
    await act(async () => {
      await t.ui.mockInput.typeText("download");
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("Download video / audio");
    expect(t.ui.captureCharFrame()).not.toContain("Move around");
    await t.key("return");
    expect(t.ui.captureCharFrame()).toContain("Filter: download");
    await t.key("/");
    await act(async () => {
      await t.ui.mockInput.typeText("qqqq");
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("No matching shortcuts");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("Keyboard shortcuts");
    expect(t.ui.captureCharFrame()).toContain("Move around");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
    expect(t.ui.captureCharFrame()).toContain("Video 00");
    expect(t.store.current.videos).toHaveLength(30);
  } finally {
    t.close();
  }
});

test("Shift-Y resolves imported titles/creators/images in the current view without reading or changing user-owned state", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => ({
    ...fixture(),
    channels: [],
    videos: fixture()
      .videos.slice(0, 3)
      .map((v) => ({
        ...v,
        title: "Unknown title (imported)",
        channel: "Unknown creator",
        channel_id: "",
        later: true,
        history_events: ["2025-01-01T00:00:00Z"],
      })),
  }));
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    thumbnailMode: "url" as const,
    imageProtocol: "blocks" as const,
  };
  config.ytDlp = executable(
    dir,
    `const id=new URL(process.argv.at(-1)).searchParams.get('v');console.log(JSON.stringify({id,title:'Resolved fixture '+id,channel_id:'UC0000000000000000000003',channel:'Fixture creator',duration:250}))`,
  );
  config.curl = executable(
    dir,
    `const a=process.argv.slice(2);await Bun.write(a[a.indexOf('--output')+1],Buffer.from(${JSON.stringify(thumbnailPng)},'base64'))`,
  );
  const ui = await testRender(
    <App store={store} config={config} directory={dir} onQuit={async () => {}} />,
    { width: 140, height: 36 },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(20);
      await ui.flush();
    });
  };
  const key = async (key: string) => {
    await act(async () => {
      ui.mockInput.pressKey(key);
      await Bun.sleep(20);
    });
    await flush();
  };
  try {
    await flush();
    await key("2");
    expect(ui.captureCharFrame()).toContain("Shift-Y: resolve view");
    await key("Y");
    await until(() => store.current.videos.every((v) => v.details_fetched_at), flush);
    await until(() => ui.captureCharFrame().includes("3 resolved"), flush);
    expect(ui.captureCharFrame()).toContain("Resolved fixture");
    expect(store.current.channels).toHaveLength(0);
    expect(
      store.current.videos.every((v) => v.later && v.history_events?.length && !v.watched),
    ).toBe(true);
    expect(readFileSync(join(dir, "thumbnails/demo0000000-url.img")).length).toBeGreaterThan(0);
    await key("3");
    expect(ui.captureCharFrame()).toContain("Viewed / history");
    expect(ui.captureCharFrame()).toContain("visited");
  } finally {
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("sidebar groups collapse creators/playlists/archive without changing the active view", async () => {
  const t = await setup(140, 36);
  try {
    expect(t.ui.captureCharFrame()).toContain("▸ Creators (2)");
    expect(t.ui.captureCharFrame()).not.toContain("    Alpha");
    for (let i = 0; i < 7; i++) await t.key("j");
    await t.key("return");
    expect(t.ui.captureCharFrame()).toContain("▾ Creators (2)");
    expect(t.ui.captureCharFrame()).toContain("    Alpha");
    await t.key("return");
    expect(t.ui.captureCharFrame()).not.toContain("    Alpha");
    expect(t.store.current.channels).toHaveLength(2);
  } finally {
    t.close();
  }
});

test("description links open cached videos, creator previews and playlists inside ytui without autoplay or library writes", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  const lib = fixture();
  lib.videos[0]!.description =
    "Fixture description.\nhttps://youtu.be/demo0000001\nhttps://www.youtube.com/@fixture_creator\nhttps://www.youtube.com/playlist?list=PL_fixture\n";
  store.update(() => lib);
  const config = loadRuntimeConfig(join(dir, "none"));
  const log = join(dir, "calls");
  config.mpv = "/never-autoplay";
  config.ytDlp = executable(
    dir,
    `const a=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');if(a.at(-1).includes('/playlist?'))console.log(JSON.stringify({title:'Linked playlist fixture',entries:[{id:'lmnopqrstuv',title:'Playlist child fixture'}]}));else console.log(JSON.stringify({channel_id:'UC0000000000000000000003',channel:'Linked creator fixture',entries:[{id:'abcdefghijk',title:'Creator child fixture'}]}))`,
  );
  const ui = await testRender(
    <App store={store} config={config} directory={dir} onQuit={async () => {}} />,
    { width: 140, height: 40 },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(25);
      await ui.flush();
    });
  };
  const key = async (key: string) => {
    await act(async () => {
      ui.mockInput.pressKey(key.length > 1 ? key.toUpperCase() : key);
      await Bun.sleep(key === "escape" ? 160 : 20);
    });
    await flush();
  };
  const before = readFileSync(store.path, "utf8");
  try {
    await flush();
    await key("return");
    await key("]");
    await key("return");
    expect(ui.captureCharFrame()).toContain("Linked video · cached");
    expect(ui.captureCharFrame()).toContain("Video 01");
    expect(() => readFileSync(log)).toThrow();
    await key("escape");
    await key("]");
    await key("]");
    const creatorLink = ui.renderer.root.findDescendantById("detail-link-1")!;
    await act(async () => {
      await ui.mockMouse.click(creatorLink.x + 2, creatorLink.y);
    });
    await flush();
    await until(() => ui.captureCharFrame().includes("Creator child fixture"), flush);
    expect(ui.captureCharFrame()).toContain("Linked creator fixture");
    await key("escape");
    await key("]");
    await key("]");
    await key("]");
    await key("return");
    await until(() => ui.captureCharFrame().includes("Playlist child fixture"), flush);
    expect(ui.captureCharFrame()).toContain("Linked playlist fixture");
    const argv = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s) as string[]);
    expect(argv).toHaveLength(3);
    expect(argv.every((args) => args.includes("--flat-playlist"))).toBe(true);
    expect(readFileSync(store.path, "utf8")).toBe(before);
  } finally {
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("focused details keep keycap controls and scroll the source URL into view", async () => {
  const t = await setup(80, 24);
  try {
    await t.key("tab");
    expect(t.ui.captureCharFrame()).toContain("[ ]  links");
    expect(t.ui.captureCharFrame()).not.toContain("https://www.youtube.com/watch?v=demo0000000");
    await t.key("]");
    expect(t.ui.captureCharFrame()).toContain("https://www.youtube.com/watch?v=demo0000000");
    const link = t.ui.renderer.root.findDescendantById("detail-link-0")!;
    expect(link.y + link.height).toBeLessThanOrEqual(21);
  } finally {
    t.close();
  }
});

test("title and creator share a text column; sidebar selection fills its whole interior", async () => {
  const t = await setup();
  try {
    const spans = t.ui.captureSpans().lines;
    const sidebar = spans.find((line) =>
      line.spans
        .map((s) => s.text)
        .join("")
        .includes("▎ Inbox"),
    )!;
    const { colors } = await import("../src/theme.js");
    const { RGBA } = await import("@opentui/core");
    expect(
      sidebar.spans
        .filter((s) => s.bg.equals(RGBA.fromHex(colors.panelActive)))
        .reduce((n, s) => n + s.width, 0),
    ).toBeGreaterThanOrEqual(24);
    const rows = t.ui.captureCharFrame().split("\n");
    const row = rows.findIndex((line) => line.includes("▎ Video 00"));
    expect(row).toBeGreaterThan(0);
    expect(rows[row + 1]!.indexOf("Alpha")).toBe(rows[row]!.indexOf("Video 00"));
  } finally {
    t.close();
  }
});

for (const [width, height] of [
  [80, 24],
  [50, 16],
])
  test(`compact ${width}x${height} starts with videos and exposes library/details deliberately`, async () => {
    const t = await setup(width, height);
    try {
      expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
      expect(t.ui.captureCharFrame()).toContain("Video 00");
      await t.key("j");
      await t.key("h");
      expect(t.ui.renderer.root.findDescendantById("active-pane-sidebar")).toBeDefined();
      expect(t.ui.captureCharFrame()).toContain("Watch Later");
      await t.key("l");
      expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
      await t.key("tab");
      expect(t.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
    } finally {
      t.close();
    }
  });

test("shrinking a sidebar-focused window surfaces videos without losing the selection", async () => {
  const t = await setup();
  try {
    await act(async () => {
      t.ui.resize(80, 24);
      await Bun.sleep(80);
    });
    await t.flush();
    expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(t.ui.captureCharFrame()).toContain("▎ Video 00");
    await t.key("h");
    expect(t.ui.renderer.root.findDescendantById("active-pane-sidebar")).toBeDefined();
  } finally {
    t.close();
  }
});

test("local highlight and click fetch thumbnails automatically, but startup stays offline and rapid navigation is debounced", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const log = join(dir, "requests");
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    thumbnailMode: "url" as const,
    curl: executable(
      dir,
      `const a=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},a.at(-1)+'\\n');await Bun.write(a[a.indexOf('--output')+1],Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2Nk+P+/HgAFgwJ/lwpZ3AAAAABJRU5ErkJggg==','base64'))`,
    ),
  };
  const ui = await testRender(
    <App store={store} config={config} directory={dir} onQuit={async () => {}} />,
    { width: 140, height: 36 },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(30);
      await ui.flush();
    });
  };
  const before = readFileSync(store.path, "utf8");
  try {
    await act(async () => {
      await Bun.sleep(300);
      await ui.flush();
    });
    expect(() => readFileSync(log)).toThrow();
    await act(async () => {
      ui.mockInput.pressKey("RETURN");
      await Bun.sleep(10);
      ui.mockInput.pressKey("j");
      ui.mockInput.pressKey("j");
    });
    await until(() => {
      try {
        return readFileSync(log, "utf8").includes("demo0000002");
      } catch {
        return false;
      }
    }, flush);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    const row = ui.renderer.root.findDescendantById("local-video-demo0000003")!;
    await act(async () => {
      await ui.mockMouse.moveTo(row.x + 4, row.y);
      await Bun.sleep(250);
    });
    await flush();
    expect(ui.captureCharFrame()).toContain("▎ Video 02");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    await act(async () => {
      await ui.mockMouse.click(row.x + 4, row.y);
    });
    await until(() => {
      try {
        return readFileSync(log, "utf8").includes("demo0000003");
      } catch {
        return false;
      }
    }, flush);
    expect(ui.captureCharFrame()).toContain("▎ Video 03");
    await act(async () => {
      await ui.mockMouse.scroll(row.x + 4, row.y, "down");
    });
    await flush();
    expect(ui.captureCharFrame()).toContain("▎ Video 04");
    expect(readFileSync(store.path, "utf8")).toBe(before);
  } finally {
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("channel jump uses cached videos, Shorts tab fetches a bounded flat preview, and mouse navigation never plays or subscribes", async () => {
  const t = await setup();
  const log = join(t.dir, "channel-calls");
  t.config.ytDlp = executable(
    t.dir,
    `const a=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');console.log(JSON.stringify({channel_id:'UC0000000000000000000001',channel:'Alpha',entries:[{id:'abcdefghijk',title:'Short fixture'}]}))`,
  );
  const before = readFileSync(t.store.path, "utf8");
  try {
    const row = t.ui.renderer.root.findDescendantById("local-video-demo0000001")!;
    await act(async () => {
      await t.ui.mockMouse.click(row.x + 4, row.y);
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("▎ Video 01");
    await t.key("g");
    expect(t.ui.captureCharFrame()).toContain("Alpha · videos");
    expect(() => readFileSync(log)).toThrow();
    await t.key("g", true);
    await until(() => t.ui.captureCharFrame().includes("Short fixture"), t.flush);
    expect(t.ui.captureCharFrame()).toContain("Alpha · shorts");
    const args = JSON.parse(readFileSync(log, "utf8").trim()) as string[];
    expect(args.at(-1)).toBe("https://www.youtube.com/channel/UC0000000000000000000001/shorts");
    expect(args).toContain("--flat-playlist");
    expect(args).toContain("--playlist-end");
    const videosTab = t.ui.renderer.root.findDescendantById("channel-tab-videos")!;
    await act(async () => {
      await t.ui.mockMouse.click(videosTab.x + 3, videosTab.y);
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("Alpha · videos");
    expect(readFileSync(t.store.path, "utf8")).toBe(before);
    await t.key("h");
    const watchLater = t.ui.renderer.root.findDescendantById("sidebar-row-1")!;
    await act(async () => {
      await t.ui.mockMouse.click(watchLater.x + 4, watchLater.y);
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("Watch Later · 0");
  } finally {
    t.close();
  }
});

test("Space batches background notes while navigation stays responsive; e opens the completed file explicitly", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    notesDirectory: join(dir, "notes"),
    mpv: "/usr/bin/false",
    ai: { endpoint: "http://127.0.0.1:1234/v1", model: "fixture", allowRemote: false },
  };
  const { mkdirSync, readdirSync } = await import("node:fs");
  mkdirSync(join(dir, "transcripts"));
  for (const video of fixture().videos.slice(0, 2))
    writeFileSync(join(dir, "transcripts", `${video.id}.txt`), "Source fact.");
  config.curl = executable(
    dir,
    `await Bun.sleep(300);console.log(JSON.stringify({choices:[{message:{content:'Source fact [L1].'}}]}))`,
  );
  let opened = "";
  let shutdown = async () => {};
  const ui = await testRender(
    <App
      store={store}
      config={config}
      directory={dir}
      onStartNoteWorker={fixtureWorker(dir, config)}
      onQuit={async () => {}}
      onRegisterShutdown={(close) => {
        shutdown = close;
      }}
      onOpenNote={async (path) => {
        opened = path;
      }}
    />,
    { width: 140, height: 36 },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(30);
      await ui.flush();
    });
  };
  const key = async (key: string) => {
    await act(async () => {
      ui.mockInput.pressKey(key.length > 1 ? key.toUpperCase() : key);
      await Bun.sleep(15);
    });
    await flush();
  };
  const before = readFileSync(store.path, "utf8");
  try {
    await flush();
    await key("return");
    await key(" ");
    await key("j");
    await key(" ");
    expect(ui.captureCharFrame()).toContain("2 selected");
    await key("z");
    await key("j");
    expect(ui.captureCharFrame()).toContain("▎ Video 02");
    await until(() => ui.captureCharFrame().includes("2 saved"), flush);
    expect(ui.captureCharFrame()).not.toContain("Draft notes");
    expect(opened).toBe("");
    expect(ui.captureCharFrame()).toContain("Note saved · e opens in Neovim");
    expect(ui.captureCharFrame()).not.toContain(config.notesDirectory);
    await key("?");
    await key("!");
    expect(ui.captureCharFrame()).toContain(config.notesDirectory);
    await key("escape");
    const files = readdirSync(config.notesDirectory).filter((name) => name.endsWith(".org"));
    expect(files).toHaveLength(2);
    expect(files.every((name) => name.includes("Alpha") && name.includes("Video"))).toBe(true);
    expect(readFileSync(join(config.notesDirectory, files[0]!), "utf8")).toContain(
      "** Source transcript",
    );
    await key("V");
    expect(ui.captureCharFrame()).toContain("Draft notes");
    await key("escape");
    await key("e");
    expect(opened.startsWith(config.notesDirectory)).toBe(true);
    expect(readFileSync(store.path, "utf8")).toBe(before);
  } finally {
    await shutdown();
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("y copies the highlighted canonical video URL without fetching metadata or changing library state", async () => {
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  const config = {
    ...loadRuntimeConfig(join(dir, "none")),
    notesDirectory: join(dir, "notes"),
    ytDlp: "/never-run",
    mpv: "/never-run",
    curl: "/never-run",
  };
  const copied: string[] = [];
  let shutdown = async () => {};
  const ui = await testRender(
    <App
      store={store}
      config={config}
      directory={dir}
      onQuit={async () => {}}
      onCopyUrl={async (url) => {
        copied.push(url);
        return "Video URL copied.";
      }}
      onRegisterShutdown={(close) => {
        shutdown = close;
      }}
    />,
    { width: 80, height: 24 },
  );
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(25);
      await ui.flush();
    });
  };
  const key = async (key: string) => {
    await act(async () => {
      ui.mockInput.pressKey(key);
    });
    await flush();
  };
  const before = readFileSync(store.path, "utf8");
  try {
    await flush();
    const row = ui.renderer.root.findDescendantById("local-video-demo0000001")!;
    await act(async () => {
      await ui.mockMouse.moveTo(row.x + 4, row.y);
    });
    await flush();
    await key("y");
    expect(copied).toEqual(["https://www.youtube.com/watch?v=demo0000000"]);
    expect(ui.captureCharFrame()).toContain("Video URL copied.");
    await key("j");
    await key("y");
    expect(copied[1]).toBe("https://www.youtube.com/watch?v=demo0000001");
    await key("/");
    await key("y");
    expect(copied).toHaveLength(2);
    expect(readFileSync(store.path, "utf8")).toBe(before);
  } finally {
    await shutdown();
    act(() => ui.renderer.destroy());
    store.close();
  }
});

test("search result hover does not select; left click does", async () => {
  const dir = temporary();
  const config = loadRuntimeConfig(join(dir, "none"));
  const videos = fixture().videos.slice(0, 2);
  const selections: string[] = [];
  const ui = await testRender(
    <box flexDirection="column">
      {videos.map((video, index) => (
        <SearchRow
          key={video.id}
          video={video}
          active={index === 0}
          config={config}
          directory={dir}
          version={0}
          onSelect={() => selections.push(video.id)}
        />
      ))}
    </box>,
    { width: 80, height: 20 },
  );
  try {
    await act(async () => {
      await ui.flush();
    });
    const row = ui.renderer.root.findDescendantById("search-video-demo0000001")!;
    await act(async () => {
      await ui.mockMouse.moveTo(row.x + 25, row.y + 2);
    });
    await ui.flush();
    expect(selections).toHaveLength(0);
    await act(async () => {
      await ui.mockMouse.click(row.x + 25, row.y + 2);
    });
    await ui.flush();
    expect(selections).toEqual(["demo0000001"]);
  } finally {
    act(() => ui.renderer.destroy());
  }
});

test("sidebar / filters collapsed creators, activates the matched view, and leaves video results alone", async () => {
  const t = await setup();
  try {
    await t.key("/");
    await act(async () => {
      await t.ui.mockInput.typeText("Beta");
    });
    await t.flush();
    let frame = t.ui.captureCharFrame();
    expect(frame).toContain("Beta");
    expect(frame).not.toContain("Watch Later");
    expect(frame).toContain("Video 00");
    expect(frame).toContain("Inbox · 30");
    await t.key("return");
    await t.key("j");
    await t.key("return");
    frame = t.ui.captureCharFrame();
    expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
    expect(frame).toContain("Beta · 0");
    expect(frame).toContain("Nothing cached here");
    await t.key("h");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("Watch Later");
    expect(t.ui.captureCharFrame()).toContain("Alpha");
  } finally {
    t.close();
  }
});

test("sidebar and video filters remain independent, with an explicit empty state and Escape reset", async () => {
  const t = await setup();
  try {
    await t.key("return");
    await t.key("/");
    await act(async () => {
      await t.ui.mockInput.typeText("Video 29");
    });
    await t.flush();
    await t.key("return");
    await t.key("h");
    await t.key("/");
    await act(async () => {
      await t.ui.mockInput.typeText("no such creator");
    });
    await t.flush();
    expect(t.ui.captureCharFrame()).toContain("No sidebar matches");
    expect(t.ui.captureCharFrame()).toContain("Video 29");
    expect(t.ui.captureCharFrame()).toContain("Inbox · 1");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("Watch Later");
    expect(t.ui.captureCharFrame()).toContain("Inbox · 1");
    await t.key("l");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("Inbox · 30");
  } finally {
    t.close();
  }
});

for (const [width, height] of [
  [50, 16],
  [80, 24],
  [160, 44],
])
  test(`quiet chrome uses one header and one hint row at ${width}x${height}`, async () => {
    const t = await setup(width, height);
    try {
      const frame = t.ui.captureCharFrame();
      const header = t.ui.renderer.root.findDescendantById("app-header")!;
      expect(header.y).toBe(0);
      expect(header.height).toBe(1);
      expect(t.ui.renderer.root.findDescendantById("app-status")).toBeUndefined();
      expect(frame).not.toContain("Focus:");
      expect(frame).not.toContain("cached videos");
      expect(frame).not.toContain("No refresh requested");
      expect(frame.split("\n").at(-2)).toContain("q  quit");
      const detailsTab = t.ui.renderer.root.findDescendantById("pane-tab-details")!;
      await act(async () => {
        await t.ui.mockMouse.click(detailsTab.x + 2, detailsTab.y);
      });
      await t.flush();
      expect(t.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
      expect(t.ui.captureCharFrame()).toContain("Preview");
      await t.key("tab", true);
      expect(t.ui.renderer.root.findDescendantById("active-pane-videos")).toBeDefined();
      expect(readFileSync(t.store.path, "utf8")).toContain('"Video 00"');
    } finally {
      t.close();
    }
  });

test("minimum-size submitted video filter stays visible until Escape clears it", async () => {
  const t = await setup(50, 16);
  try {
    await t.key("/");
    await act(async () => {
      await t.ui.mockInput.typeText("Video 29");
    });
    await t.flush();
    await t.key("return");
    expect(t.ui.captureCharFrame()).toContain("Inbox · 1 · / Video 29");
    expect(t.ui.captureCharFrame()).toContain("▎ Video 29");
    expect(t.ui.captureCharFrame()).not.toContain("Video 00");
    await t.key("escape");
    expect(t.ui.captureCharFrame()).toContain("Inbox · 30");
    expect(t.ui.captureCharFrame()).not.toContain("/ Video 29");
    expect(t.ui.captureCharFrame()).toContain("▎ Video 00");
  } finally {
    t.close();
  }
});

for (const width of [90, 100, 119])
  test(`medium ${width}-column browsing keeps Library beside Videos, never above a preview`, async () => {
    const t = await setup(width, 36);
    try {
      await t.key("h");
      const frame = t.ui.captureCharFrame();
      expect(frame).toContain("Watch Later");
      expect(frame).toContain("Video 00");
      expect(frame).not.toContain("Preview");
      const sidebar = t.ui.renderer.root.findDescendantById("sidebar-row-0")!;
      const video = t.ui.renderer.root.findDescendantById("local-video-demo0000000")!;
      expect(sidebar.y).toBe(video.y);
      expect(video.x).toBeGreaterThan(sidebar.x + sidebar.width);
      await t.key("tab");
      await t.key("tab");
      expect(t.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
      expect(t.ui.captureCharFrame()).toContain("Preview");
      expect(t.ui.captureCharFrame()).not.toContain("Watch Later");
    } finally {
      t.close();
    }
  });

test("ytui brand is bold Frappé red without recoloring the dark surfaces", async () => {
  const t = await setup(100, 36);
  try {
    const { TextAttributes } = await import("@opentui/core");
    const spans = t.ui.captureSpans().lines[0]!.spans;
    const brand = spans.find((span) => span.text.includes("ytui"))!;
    expect(brand.fg.toInts().slice(0, 3)).toEqual([231, 130, 132]);
    expect(brand.attributes & TextAttributes.BOLD).toBeTruthy();
    expect(brand.bg.toInts().slice(0, 3)).toEqual([41, 44, 60]);
  } finally {
    t.close();
  }
});

for (const width of [90, 100, 119])
  test(`medium ${width}-column details place a cached thumbnail to the left of readable text`, async () => {
    const t = await setup(width, 36);
    try {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(t.dir, "thumbnails"));
      writeFileSync(
        join(t.dir, "thumbnails", "demo0000000-url.img"),
        Buffer.from(thumbnailPng, "base64"),
      );
      t.config.thumbnailMode = "url";
      t.config.imageProtocol = "blocks";
      t.config.curl = "/never-run";
      await t.key("tab");
      await until(() => hasThumbnailPixels(t.ui), t.flush);
      expect(t.ui.renderer.root.findDescendantById("detail-horizontal")).toBeDefined();
      const image = t.ui.renderer.root.findDescendantById("selected-thumbnail")!;
      const copy = t.ui.renderer.root.findDescendantById("detail-copy")!;
      const scroll = t.ui.renderer.root.findDescendantById("detail-description")!;
      expect(copy.x).toBeGreaterThanOrEqual(image.x + image.width + 2);
      expect(copy.y).toBe(image.y);
      expect(image.width).toBeGreaterThanOrEqual(30);
      expect(image.height).toBeGreaterThanOrEqual(8);
      expect(scroll.height).toBeGreaterThanOrEqual(18);
      expect(t.ui.captureCharFrame()).toContain("Video 00");
      expect(t.ui.captureCharFrame()).toContain("[ ]  links");
    } finally {
      t.close();
    }
  });

test("resizing focused Details moves the image without hiding the selected source link", async () => {
  const t = await setup(100, 36);
  try {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(t.dir, "thumbnails"));
    writeFileSync(
      join(t.dir, "thumbnails", "demo0000000-url.img"),
      Buffer.from(thumbnailPng, "base64"),
    );
    t.config.thumbnailMode = "url";
    t.config.imageProtocol = "blocks";
    t.config.curl = "/never-run";
    const before = readFileSync(t.store.path, "utf8");
    await t.key("tab");
    await t.key("]");
    expect(t.ui.captureCharFrame()).toContain("https://www.youtube.com/watch?v=demo0000000");
    for (const width of [80, 119, 140, 100]) {
      await act(async () => {
        t.ui.resize(width, 36);
        await Bun.sleep(80);
      });
      await t.flush();
      expect(t.ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
      expect(
        t.ui.renderer.root.findDescendantById(
          width === 100 || width === 119 ? "detail-horizontal" : "detail-stacked",
        ),
      ).toBeDefined();
      expect(t.ui.captureCharFrame()).toContain("https://www.youtube.com/watch?v=demo0000000");
    }
    expect(readFileSync(t.store.path, "utf8")).toBe(before);
  } finally {
    t.close();
  }
});

for (const [width, height] of [
  [50, 16],
  [80, 24],
  [100, 36],
  [119, 28],
] as const)
  test(`compact ${width}x${height} keeps a real thumbnail and navigable content visible together`, async () => {
    const dir = temporary();
    const store = new LibraryStore(dir);
    store.update(() => fixture());
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "thumbnails"));
    for (const video of store.current.videos.slice(0, 2))
      writeFileSync(
        join(dir, "thumbnails", `${video.id}-url.img`),
        Buffer.from(thumbnailPng, "base64"),
      );
    const log = join(dir, "unexpected-thumbnail-call");
    const config = {
      ...loadRuntimeConfig(join(dir, "none")),
      thumbnailMode: "url" as const,
      imageProtocol: "blocks" as const,
      curl: executable(
        dir,
        `await Bun.write(${JSON.stringify(log)}, 'unexpected');process.exit(1)`,
      ),
      ytDlp: "/never-run",
      mpv: "/never-run",
    };
    const before = readFileSync(store.path, "utf8");
    const ui = await testRender(
      <App store={store} config={config} directory={dir} onQuit={async () => {}} />,
      { width, height },
    );
    const flush = async () => {
      await act(async () => {
        await Bun.sleep(25);
        await ui.flush();
      });
    };
    const key = async (name: string) => {
      await act(async () => {
        ui.mockInput.pressKey(name.length > 1 ? name.toUpperCase() : name);
        if (name === "escape") await Bun.sleep(160);
      });
      await flush();
    };
    try {
      await flush();
      await until(() => hasThumbnailPixels(ui), flush);
      const preview = ui.renderer.root.findDescendantById("compact-preview")!;
      const image = ui.renderer.root.findDescendantById("compact-thumbnail")!;
      const row = ui.renderer.root.findDescendantById("local-video-demo0000000")!;
      expect(image.height).toBeGreaterThanOrEqual(5);
      expect(image.width).toBeGreaterThanOrEqual(17);
      expect(image.y).toBeLessThan(row.y);
      expect(preview.height).toBeLessThanOrEqual(Math.floor(height / 3));
      expect(ui.captureCharFrame()).toContain("▎ Video 00");
      expect(ui.captureCharFrame()).not.toContain("/never-run");
      const thumbnailConfig = { ...config };
      await helpHidesThumbnails(ui, key, flush);
      expect(config).toEqual(thumbnailConfig);
      await key("j");
      expect(ui.captureCharFrame()).toContain("▎ Video 01");
      expect(ui.renderer.root.findDescendantById("compact-thumbnail")).toBeDefined();
      await key("h");
      expect(ui.captureCharFrame()).toContain("Watch Later");
      expect(ui.renderer.root.findDescendantById("compact-thumbnail")).toBeDefined();
      await act(async () => {
        await ui.mockMouse.click(image.x + 2, image.y + 1);
      });
      await flush();
      expect(ui.renderer.root.findDescendantById("active-pane-details")).toBeDefined();
      expect(ui.renderer.root.findDescendantById("compact-preview")).toBeUndefined();
      expect(ui.renderer.root.findDescendantById("selected-thumbnail")).toBeDefined();
      await helpHidesThumbnails(ui, key, flush);
      expect(config).toEqual(thumbnailConfig);
      expect(() => readFileSync(log)).toThrow();
      expect(readFileSync(store.path, "utf8")).toBe(before);
    } finally {
      act(() => ui.renderer.destroy());
      store.close();
    }
  });

for (const width of [140, 80])
  test(`help preserves cached thumbnail decode errors and local state at ${width} columns`, async () => {
    const t = await setup(width, 36);
    try {
      mkdirSync(join(t.dir, "thumbnails"));
      writeFileSync(
        join(t.dir, "thumbnails", "demo0000000-url.img"),
        Buffer.from(thumbnailPng, "base64"),
      );
      const log = join(t.dir, "unexpected-image-call");
      t.config.thumbnailMode = "url";
      t.config.imageProtocol = "blocks";
      t.config.curl = executable(t.dir, `await Bun.write(${JSON.stringify(log)}, 'unexpected')`);
      t.config.ytDlp = t.config.curl;
      const before = readFileSync(t.store.path, "utf8");
      const config = { ...t.config };
      await t.key(width === 140 ? "return" : "h");
      await until(() => hasThumbnailPixels(t.ui), t.flush);
      await helpHidesThumbnails(t.ui, t.key, t.flush);
      const image = thumbnailNodes(t.ui)[0]!;
      await act(async () => image.onError?.(new Error("fixture decode failure")));
      await t.flush();
      const errorText = width === 140 ? "fixture decode failure" : "Image unavailable · i";
      expect(t.ui.captureCharFrame()).toContain(errorText);
      expect(thumbnailNodes(t.ui)).toEqual([]);
      await t.key("?");
      expect(thumbnailNodes(t.ui)).toEqual([]);
      await t.key("escape");
      expect(t.ui.captureCharFrame()).toContain(errorText);
      expect(thumbnailNodes(t.ui)).toEqual([]);
      expect(t.config).toEqual(config);
      expect(() => readFileSync(log)).toThrow();
      expect(readFileSync(t.store.path, "utf8")).toBe(before);
    } finally {
      t.close();
    }
  });

for (const width of [140, 80])
  test(`completed search status uses warm yellow and queue errors stay red at ${width} columns`, async () => {
    const t = await setup(width, 28);
    try {
      t.config.ytDlp = executable(
        t.dir,
        `console.log(JSON.stringify({entries:Array.from({length:4},(_,i)=>({id:'warm'+String(i).padStart(7,'0'),channel_id:'UC0000000000000000000003',title:'Result '+i}))}))`,
      );
      const before = readFileSync(t.store.path, "utf8");
      await t.key("f", false, true);
      await act(async () => t.ui.mockInput.typeText("status fixture"));
      await t.flush();
      await t.key("return");
      await until(() => t.ui.captureCharFrame().includes("4 results · YouTube order"), t.flush);
      const statusSpans = () => {
        const status = t.ui.renderer.root.findDescendantById("app-status")!;
        return t.ui.captureSpans().lines[status.y]!.spans;
      };
      const notice = statusSpans().find((span) => span.text.includes("4 results"))!;
      expect(notice).toBeDefined();
      expect(notice.fg.equals(RGBA.fromHex(colors.yellow))).toBe(true);
      expect(notice.fg.toInts().slice(0, 3)).toEqual([229, 200, 144]);
      const queuePath = join(t.dir, "note-queue.json");
      writeFileSync(queuePath, "invalid fixture queue");
      await until(
        () => t.ui.captureCharFrame().includes("Invalid or unsupported note queue"),
        t.flush,
      );
      const queueError = statusSpans().find((span) =>
        span.text.includes("Invalid or unsupported"),
      )!;
      expect(queueError.fg.equals(RGBA.fromHex(colors.red))).toBe(true);
      expect(readFileSync(queuePath, "utf8")).toBe("invalid fixture queue");
      expect(readFileSync(t.store.path, "utf8")).toBe(before);
    } finally {
      t.close();
    }
  });

for (const width of [50, 80, 140])
  test(`dense search rows at ${width} columns reserve two native Unicode title lines and both metadata lines`, async () => {
    const directory = temporary();
    const config = loadRuntimeConfig(join(directory, "none"));
    const videos = fixture()
      .videos.slice(0, 2)
      .map((video, index) => ({
        ...video,
        title: `${index ? "Longword " : "長い題名 👩‍💻 "}${"界面動画🎬".repeat(80)}`,
        channel: `Creator ${index}`,
      }));
    const ui = await testRender(
      <box flexDirection="column">
        {videos.map((video, index) => (
          <SearchRow
            key={video.id}
            video={video}
            active={index === 0}
            config={config}
            directory={directory}
            version={0}
            showThumbnail={false}
          />
        ))}
      </box>,
      { width, height: 10 },
    );
    try {
      await act(async () => ui.flush());
      const rows = videos.map(
        (video) => ui.renderer.root.findDescendantById(`search-video-${video.id}`)!,
      );
      expect(rows[0]!.height).toBe(SEARCH_ROW_HEIGHT);
      expect(rows[1]!.y).toBe(rows[0]!.y + SEARCH_ROW_HEIGHT);
      const lines = ui.captureCharFrame().split("\n");
      expect(lines[0]).toContain("長い題名");
      expect(lines[1]).toContain("界");
      expect(lines[2]).toContain("Creator 0");
      expect(lines[3]).toContain("1:40");
      expect(lines[4]).toContain("Longword");
      expect(lines[6]).toContain("Creator 1");
      expect(lines[7]).toContain("1:40");
      expect(ui.captureCharFrame()).not.toContain("�");
      expect(thumbnailNodes(ui)).toEqual([]);
    } finally {
      act(() => ui.renderer.destroy());
    }
  });

for (const [width, height, capacity] of [
  [140, 28, 5],
  [50, 16, 2],
] as const)
  test(`dense ${width}x${height} search pagination keeps the last Unicode result selectable and fully visible`, async () => {
    const t = await setup(width, height);
    try {
      const entries = Array.from({ length: 12 }, (_, index) => ({
        id: `dens${String(index).padStart(7, "0")}`,
        channel_id: "UC0000000000000000000003",
        channel: "Fixture creator",
        title: `Dense ${String(index).padStart(2, "0")} ${"長い動画 👩‍💻 ".repeat(50)}`,
        duration: 100,
      }));
      mkdirSync(join(t.dir, "thumbnails"));
      for (const video of entries)
        writeFileSync(
          join(t.dir, "thumbnails", `${video.id}-url.img`),
          Buffer.from(thumbnailPng, "base64"),
        );
      const log = join(t.dir, "unexpected-dense-thumbnail-fetch");
      t.config.thumbnailMode = "url";
      t.config.imageProtocol = "blocks";
      t.config.curl = executable(t.dir, `await Bun.write(${JSON.stringify(log)}, 'unexpected')`);
      t.config.ytDlp = executable(
        t.dir,
        `console.log(JSON.stringify({entries:${JSON.stringify(entries)}}))`,
      );
      const before = readFileSync(t.store.path, "utf8");
      await t.key("f", true);
      await act(async () => t.ui.mockInput.typeText("dense fixture"));
      await t.flush();
      await t.key("return");
      await until(
        () =>
          Boolean(
            t.ui.renderer.root.findDescendantById(`result-image-${entries[capacity - 1]!.id}`),
          ),
        t.flush,
      );
      const visibleRows = () =>
        entries
          .map((video) => t.ui.renderer.root.findDescendantById(`search-video-${video.id}`))
          .filter((row) => row !== undefined);
      expect(visibleRows()).toHaveLength(capacity);
      const last = visibleRows().at(-1)!;
      const pane = last.parent!;
      expect(last.height).toBe(SEARCH_ROW_HEIGHT);
      expect(last.y + last.height).toBeLessThanOrEqual(pane.y + pane.height - 1);
      await act(async () => t.ui.mockMouse.click(last.x + 20, last.y + 1));
      await t.flush();
      expect(t.ui.captureCharFrame()).toContain(`▎ Dense ${String(capacity - 1).padStart(2, "0")}`);
      await t.key("j");
      expect(t.ui.captureCharFrame()).toContain(`▎ Dense ${String(capacity).padStart(2, "0")}`);
      expect(visibleRows()[0]?.id).toBe(`search-video-${entries[capacity]!.id}`);
      await t.key("end");
      await until(
        () => Boolean(t.ui.renderer.root.findDescendantById(`result-image-${entries[11]!.id}`)),
        t.flush,
      );
      expect(t.ui.captureCharFrame()).toContain("▎ Dense 11");
      expect(visibleRows()).toHaveLength(2);
      const final = visibleRows().at(-1)!;
      expect(final.y + final.height).toBeLessThanOrEqual(pane.y + pane.height - 1);
      expect(t.ui.captureCharFrame().split("\n")[final.y + 2]).toContain("Fixture creator");
      expect(t.ui.captureCharFrame().split("\n")[final.y + 3]).toContain("1:40");
      await t.key("home");
      expect(t.ui.captureCharFrame()).toContain("▎ Dense 00");
      expect(() => readFileSync(log)).toThrow();
      expect(readFileSync(t.store.path, "utf8")).toBe(before);
    } finally {
      t.close();
    }
  });
