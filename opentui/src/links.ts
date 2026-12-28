import type { RuntimeConfig } from "./config.js";
import { clean, type Video } from "./model.js";
import { decodeVideo, parseVideoUrl } from "./search.js";
import { runCommand } from "./process.js";

export type LinkTarget =
  | { kind: "video" | "creator" | "playlist" | "external"; url: string }
  | { kind: "search"; query: string; url: string }
  | { kind: "unsupported"; url: string };
export function safeLink(input: string): string {
  if (/[\x00-\x20\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(input))
    throw new Error("Unsafe link characters");
  const url = new URL(
    /^(?:www\.|youtube\.com\/|youtu\.be\/)/i.test(input) ? `https://${input}` : input,
  );
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Only HTTP(S) links without credentials can be opened");
  return url.href;
}
export function classifyLink(input: string): LinkTarget {
  const url = new URL(safeLink(input));
  if (
    !["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(
      url.hostname,
    )
  )
    return { kind: "external", url: url.href };
  try {
    return { kind: "video", url: parseVideoUrl(url.href) };
  } catch {
    /* Non-video YouTube links need a separate internal route. */
  }
  if (url.port) return { kind: "unsupported", url: url.href };
  const path = url.pathname.replace(/\/$/, "");
  if (
    /^\/(?:c|user)\/[^/?#]+$/.test(path) ||
    /^\/@[^/?#]+(?:\/videos)?$/.test(path) ||
    /^\/channel\/UC[\w-]{22}(?:\/videos)?$/.test(path)
  )
    return { kind: "creator", url: `https://www.youtube.com${path}` };
  if (path === "/playlist" && /^[\w-]{2,200}$/.test(url.searchParams.get("list") ?? ""))
    return {
      kind: "playlist",
      url: `https://www.youtube.com/playlist?list=${url.searchParams.get("list")}`,
    };
  const query = url.searchParams.get("search_query");
  if (path === "/results" && query?.trim())
    return { kind: "search", query: query.trim(), url: url.href };
  return { kind: "unsupported", url: url.href };
}

export type DescriptionPart = { text: string; url?: string; index?: number };
export function descriptionParts(text: string): DescriptionPart[] {
  const parts: DescriptionPart[] = [];
  let offset = 0;
  let index = 0;
  for (const match of text.matchAll(
    /(?:https?:\/\/|www\.|youtube\.com\/|youtu\.be\/)[^\s<>"\u0000-\u001f\u007f-\u009f]+/g,
  )) {
    if (index >= 200) break;
    let value = match[0].replace(/[.,;!?]+$/, "");
    while (/[)\]}]$/.test(value)) {
      const last = value.at(-1)!;
      const open = ({ ")": "(", "]": "[", "}": "{" } as Record<string, string>)[last]!;
      if (value.split(last).length <= value.split(open).length) break;
      value = value.slice(0, -1);
    }
    let url: string;
    try {
      url = safeLink(value);
    } catch {
      continue;
    }
    if (match.index > offset) parts.push({ text: text.slice(offset, match.index) });
    parts.push({ text: value, url, index: index++ });
    offset = match.index + value.length;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

export async function previewLinkedPlaylist(
  input: string,
  config: RuntimeConfig,
  signal: AbortSignal,
): Promise<{ title: string; videos: Video[] }> {
  const target = classifyLink(input);
  if (target.kind !== "playlist") throw new Error("Use a YouTube playlist URL");
  const raw: unknown = JSON.parse(
    await runCommand(
      [
        config.ytDlp,
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--flat-playlist",
        "--extractor-args",
        "youtubetab:approximate_date",
        "--playlist-end",
        "20",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--extractor-retries",
        "1",
        "--dump-single-json",
        "--",
        target.url,
      ],
      { timeoutMs: config.timeoutSeconds * 1000, signal },
    ),
  );
  signal.throwIfAborted();
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>).entries))
    throw new Error("Invalid playlist response");
  const data = raw as { title?: unknown; entries: unknown[] };
  const videos: Video[] = [];
  for (const entry of data.entries.slice(0, 20)) {
    const video = decodeVideo(entry, true);
    if (video && !videos.some((v) => v.id === video.id)) videos.push(video);
  }
  return {
    title: typeof data.title === "string" ? clean(data.title, 200) : "Playlist preview",
    videos,
  };
}

export async function openExternalLink(
  input: string,
  signal: AbortSignal,
  executable = process.platform === "darwin" ? "/usr/bin/open" : "xdg-open",
) {
  const target = classifyLink(input);
  if (target.kind !== "external") throw new Error("YouTube links must open inside ytui");
  await runCommand([executable, target.url], { timeoutMs: 5000, signal });
}
