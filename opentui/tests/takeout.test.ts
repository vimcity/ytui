import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { emptyLibrary, validateLibrary } from "../src/model.js";
import { parseCsv, previewTakeout } from "../src/takeout.js";
import { LibraryStore } from "../src/storage.js";
import { runCli } from "../src/cli.js";
import { cleanup, fixture, temporary } from "./fixtures.js";

afterEach(cleanup);
function data() {
  const root = temporary();
  const base = join(root, "Takeout", "YouTube and YouTube Music");
  mkdirSync(join(base, "subscriptions"), { recursive: true });
  mkdirSync(join(base, "playlists"));
  mkdirSync(join(base, "history"));
  writeFileSync(
    join(base, "subscriptions/subscriptions.csv"),
    'Channel Id,Channel Url,Channel Title\r\nUC0000000000000000000003,https://evil.test/,"Art, studio"\r\n',
  );
  writeFileSync(
    join(base, "playlists/Watch later-videos.csv"),
    "Video ID,Time Added\nabcdefghijk,2025-01-01T00:00:00Z\ninvalid,foo\n",
  );
  writeFileSync(
    join(base, "playlists/Liked videos.csv"),
    'Video Id,Video Url,Title,Channel\nlmnopqrstuv,https://youtu.be/lmnopqrstuv,"Title, with comma",Artist\n',
  );
  writeFileSync(join(base, "playlists/Art.csv"), "Playlist ID,Title\nPLart,Drawing references\n");
  writeFileSync(
    join(base, "playlists/Art-videos.csv"),
    "Video ID,Time Added\nlmnopqrstuv,unknown\nabcdefghijk,unknown\n",
  );
  writeFileSync(
    join(base, "history/watch-history.json"),
    JSON.stringify([
      {
        title: "Watched A talk",
        titleUrl: "https://www.youtube.com/watch?v=history0001",
        time: "2025-01-01T00:00:00Z",
        subtitles: [
          { name: "Creator", url: "https://www.youtube.com/channel/UC0000000000000000000004" },
        ],
      },
      {
        title: "Watched A talk",
        titleUrl: "https://www.youtube.com/watch?v=history0001",
        time: "2025-01-02T00:00:00Z",
      },
      { titleUrl: "https://evil.test/watch?v=abcdefghijk", time: "now" },
    ]),
  );
  return { root, base };
}

test("CSV handles BOM, escaped quotes, embedded newline, CRLF and rejects malformed input", () => {
  expect(parseCsv('\uFEFFId,Title\r\nx,"Hello, ""world""\nmore"\r\n')).toEqual([
    ["Id", "Title"],
    ["x", 'Hello, "world"\nmore'],
  ]);
  for (const text of ['a,"unclosed', 'a,"quoted"bad', 'a,b"bad'])
    expect(() => parseCsv(text)).toThrow();
});

test("Takeout imports real ID/time-only tables, metadata titles, likes, subscriptions and optional visit history", async () => {
  const { root } = data();
  const lib = emptyLibrary();
  const preview = await previewTakeout(lib, root);
  expect(lib.videos).toHaveLength(0);
  expect(preview.library.channels[0]!.url).toBe(
    "https://www.youtube.com/channel/UC0000000000000000000003/videos",
  );
  expect(preview.library.videos).toHaveLength(2);
  const later = preview.library.videos.find((v) => v.id === "abcdefghijk")!;
  expect(later).toMatchObject({
    channel_id: "",
    duration: null,
    published: null,
    later: true,
    watched: false,
  });
  expect(later.title).toBe("Unknown title (imported)");
  expect(preview.library.videos.find((v) => v.id === "lmnopqrstuv")).toMatchObject({
    liked: true,
    later: false,
    title: "Title, with comma",
  });
  expect(preview.library.playlists["Drawing references"]).toEqual(["lmnopqrstuv", "abcdefghijk"]);
  const history = await previewTakeout(preview.library, root, true);
  const visited = history.library.videos.find((v) => v.id === "history0001")!;
  expect(visited.history_events).toHaveLength(2);
  expect(visited.watched).toBe(false);
  expect(history.library.channels).toHaveLength(1); // viewing does not subscribe
  expect(visited.channel_id).toBe("UC0000000000000000000004");
  const repeat = await previewTakeout(history.library, root, true);
  expect(repeat.added).toBe(0);
  expect(repeat.updated).toBe(0);
  expect(repeat.library).toEqual(history.library);
  validateLibrary(repeat.library);
});

test("reimport preserves local toggles/metadata, decisions, playlist order, and unknown fields", async () => {
  const { root } = data();
  const first = await previewTakeout(emptyLibrary(), root);
  const v = first.library.videos[0]!;
  v.later = false;
  v.dismissed = true;
  v.decision = "do";
  v.note = "keep";
  first.library.playlists["Drawing references"]!.reverse();
  const before = structuredClone(first.library);
  const next = await previewTakeout(first.library, root);
  expect(next.library).toEqual(before);
});

test("malformed or unsupported exports fail without saving; symlinks rejected", async () => {
  const root = temporary();
  await expect(previewTakeout(emptyLibrary(), root)).rejects.toThrow("No supported");
  const { base, root: dir } = data();
  writeFileSync(join(base, "playlists/Watch later-videos.csv"), 'Video ID\n"unclosed');
  await expect(previewTakeout(emptyLibrary(), dir)).rejects.toThrow("Unclosed");
  symlinkSync(base, join(root, "link"));
  await expect(previewTakeout(emptyLibrary(), root)).rejects.toThrow("symlinks");
});

test("CLI preview is nonmutating, token binds changes, commit backs up exact bytes", async () => {
  const { root } = data();
  const dir = temporary();
  const store = new LibraryStore(dir);
  store.update(() => fixture());
  store.close();
  const path = join(dir, "library.json");
  const before = readFileSync(path, "utf8");
  await runCli(["--import-takeout", root], dir, "/unused");
  expect(readFileSync(path, "utf8")).toBe(before);
  const preview = await previewTakeout(JSON.parse(before), root);
  await expect(
    runCli(["--import-takeout", root, "--apply", "wrong"], dir, "/unused"),
  ).rejects.toThrow("mismatched");
  await runCli(["--import-takeout", root, "--apply", preview.token], dir, "/unused");
  const backup = readdirSync(dir).find((n) => n.startsWith("library.backup-"))!;
  expect(readFileSync(join(dir, backup), "utf8")).toBe(before);
  expect(JSON.parse(readFileSync(path, "utf8")).videos).toHaveLength(32);
});
