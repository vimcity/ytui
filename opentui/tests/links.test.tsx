import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyLink,
  descriptionParts,
  openExternalLink,
  previewLinkedPlaylist,
  safeLink,
} from "../src/links.js";
import { DescriptionLink } from "../src/DescriptionLink.js";
import { VideoMeta } from "../src/VideoMeta.js";
import { configureTheme } from "../src/theme.js";
import { loadRuntimeConfig } from "../src/config.js";
import { cleanup, executable, fixture, temporary } from "./fixtures.js";
afterEach(cleanup);

test("description URLs preserve readable text, trim punctuation and reject dangerous link targets", () => {
  const input =
    "See (https://youtu.be/abcdefghijk?t=20), then https://example.test/a_(b).\nwww.youtube.com/@chosen_creator";
  const parts = descriptionParts(input);
  expect(parts.map((p) => p.text).join("")).toBe(input);
  expect(parts.flatMap((p) => (p.url ? [p.url] : []))).toEqual([
    "https://youtu.be/abcdefghijk?t=20",
    "https://example.test/a_(b)",
    "https://www.youtube.com/@chosen_creator",
  ]);
  for (const value of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://name:secret@example.test",
    "https://example.test/\u001b]8;;bad",
    "https://example.test/\u202efoo",
  ])
    expect(() => safeLink(value)).toThrow();
  expect(descriptionParts("javascript:alert(1)").some((p) => p.url)).toBe(false);
});

test("YouTube videos, creators, playlists and search are routed internally; lookalikes stay external", () => {
  expect(classifyLink("https://youtu.be/abcdefghijk?t=20")).toMatchObject({
    kind: "video",
    url: "https://www.youtube.com/watch?v=abcdefghijk",
  });
  expect(classifyLink("https://www.youtube.com/@creator/videos").kind).toBe("creator");
  expect(classifyLink("https://youtube.com/playlist?list=PL_fixture").kind).toBe("playlist");
  expect(classifyLink("https://youtube.com/results?search_query=sketching")).toMatchObject({
    kind: "search",
    query: "sketching",
  });
  expect(classifyLink("https://youtube.com/feed/recommended").kind).toBe("unsupported");
  expect(classifyLink("https://youtube.com.evil.test/watch?v=abcdefghijk").kind).toBe("external");
});

test("linked playlists stay flat, finite and unknown-aware; external opener uses argv and refuses YouTube", async () => {
  const dir = temporary();
  const config = loadRuntimeConfig(join(dir, "none"));
  const log = join(dir, "args");
  config.ytDlp = executable(
    dir,
    `const a=process.argv.slice(2);await Bun.write(${JSON.stringify(log)},JSON.stringify(a));console.log(JSON.stringify({title:'Fixture playlist',entries:[{id:'abcdefghijk',title:'Fixture video',timestamp:1700000000}]}))`,
  );
  const preview = await previewLinkedPlaylist(
    "https://youtube.com/playlist?list=PL_fixture",
    config,
    new AbortController().signal,
  );
  expect(preview.videos).toHaveLength(1);
  expect(preview.videos[0]!.channel_id).toBe("");
  expect(preview.videos[0]!.published).toBe(1700000000);
  expect(preview.videos[0]!.published_source).toBe("approximate");
  const argv = JSON.parse(readFileSync(log, "utf8")) as string[];
  expect(argv).toContain("--flat-playlist");
  expect(argv[argv.indexOf("--extractor-args") + 1]).toBe("youtubetab:approximate_date");
  expect(argv[argv.indexOf("--playlist-end") + 1]).toBe("20");
  const browser = executable(
    dir,
    `await Bun.write(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2)))`,
  );
  await openExternalLink("https://example.test/?q=one;two", new AbortController().signal, browser);
  expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(["https://example.test/?q=one;two"]);
  await expect(
    openExternalLink("https://youtu.be/abcdefghijk", new AbortController().signal, browser),
  ).rejects.toThrow("inside");
});

test("native metadata spans distinguish creator, date, duration and saved state", async () => {
  configureTheme("catppuccin-frappe", {});
  const video = {
    ...fixture().videos[0]!,
    channel: "Creator fixture",
    duration: 125,
    published: Math.floor(Date.now() / 1000),
    later: true,
  };
  const ui = await testRender(<VideoMeta video={video} />, { width: 100, height: 4 });
  try {
    await act(async () => {
      await ui.flush();
    });
    const spans = ui.captureSpans().lines.flatMap((l) => l.spans);
    const color = (text: string) =>
      spans
        .find((s) => s.text.includes(text))
        ?.fg.toInts()
        .slice(0, 3);
    expect(color("Creator fixture")).toEqual([129, 200, 190]);
    expect(color("today")).toEqual([186, 187, 241]);
    expect(color("2:05")).toEqual([239, 159, 118]);
    expect(color("saved")).toEqual([166, 209, 137]);
  } finally {
    act(() => ui.renderer.destroy());
  }
});

test("links visibly highlight on hover, activate by click, and support drag selection without opening", async () => {
  let opened = 0;
  const ui = await testRender(
    <DescriptionLink
      version="fixture"
      url="https://youtu.be/abcdefghijk"
      text="https://youtu.be/abcdefghijk"
      index={0}
      active={false}
      onSelect={() => {}}
      onActivate={() => {
        opened++;
      }}
    />,
    { width: 80, height: 5 },
  );
  const flush = async () => {
    await act(async () => {
      await ui.flush();
    });
  };
  try {
    await flush();
    const link = ui.renderer.root.findDescendantById("detail-link-0")!;
    await act(async () => {
      await ui.mockMouse.moveTo(link.x + 2, link.y);
    });
    await flush();
    expect(
      ui
        .captureSpans()
        .lines.flatMap((l) => l.spans)
        .some((s) => s.text.includes("youtu.be") && s.bg.toInts()[0] === 231),
    ).toBe(true);
    await act(async () => {
      await ui.mockMouse.click(link.x + 2, link.y);
    });
    await flush();
    expect(opened).toBe(1);
    await act(async () => {
      await ui.mockMouse.drag(link.x + 2, link.y, link.x + 12, link.y);
    });
    await flush();
    expect(opened).toBe(1);
    expect(ui.renderer.getSelection()?.getSelectedText()).toBeTruthy();
  } finally {
    act(() => ui.renderer.destroy());
  }
});
