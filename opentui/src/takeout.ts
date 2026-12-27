import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import {
  clean,
  validChannelId,
  validVideoId,
  validateLibrary,
  type Library,
  type Video,
} from "./model.js";
import { parseVideoUrl } from "./search.js";

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let ended = false;
  const push = () => {
    row.push(field);
    field = "";
    ended = false;
  };
  const finish = () => {
    push();
    if (row.some((v) => v.trim())) rows.push(row);
    row = [];
  };
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          ended = true;
        }
      } else field += c;
    } else if (c === '"') {
      if (field || ended) throw new Error("Malformed CSV quoting");
      quoted = true;
    } else if (c === ",") push();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      finish();
    } else {
      if (ended && c.trim()) throw new Error("Unexpected text after CSV quote");
      if (!ended) field += c;
    }
  }
  if (quoted) throw new Error("Unclosed CSV quote");
  if (field || row.length || ended) finish();
  return rows;
}
const key = (s: string) => s.trim().toLowerCase().replace(/[ _-]/g, "");
const videoId = (s: string): string | null => {
  if (validVideoId(s.trim())) return s.trim();
  try {
    return new URL(parseVideoUrl(s)).searchParams.get("v");
  } catch {
    return null;
  }
};
const channelId = (s: string): string => {
  const id = s.match(/^https:\/\/(?:www\.)?youtube\.com\/channel\/(UC[\w-]{22})(?:[/?#]|$)/)?.[1];
  return id && validChannelId(id) ? id : "";
};
export type ImportPreview = {
  library: Library;
  token: string;
  files: string[];
  added: number;
  updated: number;
  creators: number;
  playlists: number;
  skipped: number;
  warnings: string[];
};

export async function previewTakeout(
  current: Library,
  directory: string,
  includeHistory = false,
): Promise<ImportPreview> {
  const library = structuredClone(current);
  const videos = new Map(library.videos.map((v) => [v.id, v]));
  const paths: string[] = [];
  let total = 0;
  async function walk(dir: string, depth = 0) {
    if (depth > 5) throw new Error("Takeout directory nesting exceeds limit");
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.isSymbolicLink()) throw new Error("Takeout symlinks are not supported");
      if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
      else if (/\.csv$|watch-history\.json$|watch-history\.html$/i.test(entry.name)) {
        paths.push(join(dir, entry.name));
        if (paths.length > 2000) throw new Error("Too many Takeout files");
      }
    }
  }
  await walk(directory);
  const result: ImportPreview = {
    library,
    token: "",
    files: [],
    added: 0,
    updated: 0,
    creators: 0,
    playlists: 0,
    skipped: 0,
    warnings: [],
  };
  const original = new Map(current.videos.map((v) => [v.id, JSON.stringify(v)]));
  const source = (v: Video, file: string) => {
    v.import_sources = [...new Set([...(v.import_sources ?? []), file])].sort();
  };
  function ensure(id: string): Video {
    let v = videos.get(id);
    if (!v) {
      v = {
        id,
        channel_id: "",
        channel: "Unknown creator",
        title: "Unknown title (imported)",
        duration: null,
        published: null,
        discovered_at: 0,
        later: false,
        watched: false,
        dismissed: false,
      };
      videos.set(id, v);
      library.videos.push(v);
    }
    return v;
  }
  const playlist = (name: string, ids: string[]) => {
    name = clean(name, 60).trim();
    if (!name) throw new Error("Empty imported playlist name");
    const existing = Object.hasOwn(library.playlists, name) ? library.playlists[name]! : [];
    Object.defineProperty(library.playlists, name, {
      value: [...new Set([...existing, ...ids])],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  };
  const playlistTitles = new Map<string, string>();
  paths.sort(
    (a, b) =>
      Number(/-videos\.csv$/i.test(a)) - Number(/-videos\.csv$/i.test(b)) || a.localeCompare(b),
  );
  for (const path of paths) {
    const name = basename(path).toLowerCase();
    const file = relative(directory, path);
    const isHistory = name.startsWith("watch-history.");
    if (isHistory && !includeHistory) continue;
    if (name.endsWith(".html")) {
      result.warnings.push(`${file}: HTML history unsupported; request JSON in Takeout`);
      continue;
    }
    if (isHistory || name.endsWith(".csv")) {
      const info = await lstat(path);
      total += info.size;
      if (!info.isFile() || info.size > 64 * 1024 * 1024 || total > 256 * 1024 * 1024)
        throw new Error("Takeout file/aggregate size limit exceeded");
      const text = await readFile(path, "utf8");
      if (isHistory) {
        const entries: unknown = JSON.parse(text);
        if (!Array.isArray(entries)) throw new Error(`Invalid history JSON: ${file}`);
        for (const raw of entries) {
          if (!raw || typeof raw !== "object") {
            result.skipped++;
            continue;
          }
          const e = raw as Record<string, unknown>;
          const id = typeof e.titleUrl === "string" ? videoId(e.titleUrl) : null;
          const time =
            typeof e.time === "string" && Number.isFinite(Date.parse(e.time))
              ? new Date(e.time).toISOString()
              : null;
          if (!id || !time) {
            result.skipped++;
            continue;
          }
          const v = ensure(id);
          source(v, file);
          v.history_events = [...new Set([...(v.history_events ?? []), time])].sort();
          if (v.title === "Unknown title (imported)" && typeof e.title === "string")
            v.title = clean(e.title.replace(/^Watched /, ""), 500);
          if (!v.channel_id && Array.isArray(e.subtitles))
            for (const sub of e.subtitles) {
              if (sub && typeof sub === "object") {
                const c = sub as Record<string, unknown>;
                if (typeof c.url === "string") v.channel_id = channelId(c.url);
                if (typeof c.name === "string") v.channel = clean(c.name, 200);
              }
            }
        }
        result.files.push(file);
        continue;
      }
      const rows = parseCsv(text);
      if (!rows.length) continue;
      if (name === "subscriptions.csv") {
        const header = rows[0]!.map(key);
        const idIndex = header.indexOf("channelid");
        const titleIndex = header.indexOf("channeltitle");
        if (idIndex < 0 || titleIndex < 0)
          throw new Error(`Unsupported subscription headers: ${file} (export English headers)`);
        for (const row of rows.slice(1)) {
          const id = row[idIndex]?.trim();
          if (!validChannelId(id)) {
            result.skipped++;
            continue;
          }
          if (!library.channels.some((c) => c.id === id))
            library.channels.push({
              id,
              name: clean(row[titleIndex] ?? "Unknown creator", 200),
              url: `https://www.youtube.com/channel/${id}/videos`,
              refreshed_at: 0,
            });
        }
        result.files.push(file);
        continue;
      }
      let header: string[] | null = null;
      const ids: string[] = [];
      let title = basename(path, ".csv").replace(/-videos$/i, "");
      title = playlistTitles.get(title) ?? title;
      let recognized = false;
      let metadata = false;
      for (const row of rows) {
        const keys = row.map(key);
        if (
          keys.includes("playlisttitle") ||
          keys.includes("playlistid") ||
          (name === "playlists.csv" && keys.includes("title"))
        ) {
          metadata = true;
          header = keys;
          continue;
        }
        if (keys.includes("videoid") || keys.includes("videourl")) {
          header = keys;
          recognized = true;
          continue;
        }
        if (!header) continue;
        if (!header.includes("videoid") && !header.includes("videourl")) {
          const t = row[header.indexOf("playlisttitle")] ?? row[header.indexOf("title")];
          if (t?.trim()) {
            title = t.trim();
            playlistTitles.set(basename(path, ".csv"), title);
            const pid = row[header.indexOf("playlistid")];
            if (pid) playlistTitles.set(pid, title);
          }
          continue;
        }
        const get = (...names: string[]) => {
          for (const n of names) {
            const i = header!.indexOf(n);
            if (i >= 0 && row[i]?.trim()) return row[i]!.trim();
          }
          return "";
        };
        const id = videoId(get("videoid", "videourl"));
        if (!id) {
          result.skipped++;
          continue;
        }
        ids.push(id);
        const v = ensure(id);
        source(v, file);
        const t = get("title", "videotitle");
        if (t && v.title === "Unknown title (imported)") v.title = clean(t, 500);
        const cid = get("channelid");
        if (!v.channel_id && validChannelId(cid)) v.channel_id = cid;
        const c = get("channeltitle", "channel");
        if (c && v.channel === "Unknown creator") v.channel = clean(c, 200);
        const special = title.toLowerCase().replace(/[ _-]/g, "");
        if (special === "watchlater" || special === "wl") {
          if (!original.has(id)) v.later = true;
        }
        if (special === "likedvideos" || special === "likes" || special === "ll") v.liked = true;
      }
      if (recognized) {
        if (!/^(watch[ _-]?later|wl)$/i.test(title)) playlist(title, ids);
        result.files.push(file);
      } else if (metadata) {
        result.files.push(file);
      } else if (name !== "playlists.csv")
        result.warnings.push(`${file}: no recognized video table`);
    }
  }
  if (!result.files.length)
    throw new Error(
      "No supported Takeout data found. Extract ZIP first; history requires --history and JSON.",
    );
  result.added = library.videos.filter((v) => !original.has(v.id)).length;
  result.updated = library.videos.filter(
    (v) => original.has(v.id) && original.get(v.id) !== JSON.stringify(v),
  ).length;
  result.creators = library.channels.length - current.channels.length;
  result.playlists = Object.keys(library.playlists).filter(
    (name) => !Object.hasOwn(current.playlists, name),
  ).length;
  validateLibrary(library);
  result.token = createHash("sha256")
    .update(JSON.stringify({ before: current, after: library }))
    .digest("hex")
    .slice(0, 24);
  return result;
}
