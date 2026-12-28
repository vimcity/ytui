import type { RuntimeConfig } from "./config.js";
import { clean, now, validChannelId, validVideoId, type Library, type Video } from "./model.js";
import { runCommand } from "./process.js";
import { cleanMultiline, mergeVideoDetails, VIDEO_DETAIL_FIELDS } from "./services.js";
import { decodePublishedDate } from "./publishedDate.js";

export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_MAX_PAGES = 5;

export function parseVideoUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter a YouTube video URL");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port)
    throw new Error("Unsupported YouTube URL");
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  const id =
    host === "youtu.be" && parts.length === 1
      ? parts[0]
      : ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(host)
        ? url.pathname === "/watch"
          ? url.searchParams.get("v")
          : parts.length === 2 && ["shorts", "live", "embed"].includes(parts[0]!)
            ? parts[1]
            : null
        : null;
  if (!validVideoId(id))
    throw new Error("Use a YouTube watch, youtu.be, Shorts, live, or embed video URL");
  return `https://www.youtube.com/watch?v=${id}`;
}

const nonNegativeInteger = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
export function decodeVideo(
  raw: unknown,
  allowUnknownCreator = false,
  timestampSource: "approximate" | "upload_timestamp" = "approximate",
): Video | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  if (!validVideoId(data.id) || (!validChannelId(data.channel_id) && !allowUnknownCreator))
    return null;
  return {
    id: data.id,
    channel_id: validChannelId(data.channel_id) ? data.channel_id : "",
    title: typeof data.title === "string" ? clean(data.title, 500) : "Unknown title",
    channel: typeof data.channel === "string" ? clean(data.channel, 200) : "Unknown creator",
    duration:
      typeof data.duration === "number" && Number.isFinite(data.duration) && data.duration >= 0
        ? nonNegativeInteger(Math.floor(data.duration))
        : null,
    ...decodePublishedDate(data, timestampSource),
    discovered_at: now(),
    description:
      typeof data.description === "string" ? cleanMultiline(data.description, 10_000) : null,
    view_count: nonNegativeInteger(data.view_count),
    like_count: nonNegativeInteger(data.like_count),
    comment_count: nonNegativeInteger(data.comment_count),
    watched: false,
    later: false,
    dismissed: false,
  };
}

const args = (config: RuntimeConfig) => [
  config.ytDlp,
  "--ignore-config",
  "--no-warnings",
  "--skip-download",
  "--socket-timeout",
  "15",
  "--retries",
  "1",
  "--extractor-retries",
  "1",
];

export async function searchVideos(
  query: string,
  page: number,
  config: RuntimeConfig,
  signal?: AbortSignal,
) {
  query = query.trim();
  if (!query || query.length > 300 || /[\x00-\x1f\x7f]/.test(query))
    throw new Error("Search must be 1–300 characters without control characters");
  if (!Number.isInteger(page) || page < 1 || page > SEARCH_MAX_PAGES)
    throw new Error("Search page limit reached; refine your query");
  const end = page * SEARCH_PAGE_SIZE;
  const raw: unknown = JSON.parse(
    await runCommand(
      [
        ...args(config),
        "--flat-playlist",
        "--extractor-args",
        "youtubetab:approximate_date",
        "--dump-single-json",
        "--playlist-start",
        String(end - SEARCH_PAGE_SIZE + 1),
        "--playlist-end",
        String(end),
        "--",
        `ytsearch${end}:${query}`,
      ],
      { timeoutMs: config.timeoutSeconds * 1000, ...(signal ? { signal } : {}) },
    ),
  );
  signal?.throwIfAborted();
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>).entries))
    throw new Error("Invalid search response");
  const entries = (raw as { entries: unknown[] }).entries.slice(0, SEARCH_PAGE_SIZE);
  const videos: Video[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const video = decodeVideo(entry);
    if (!video) skipped++;
    else if (!videos.some((existing) => existing.id === video.id)) videos.push(video);
  }
  return {
    videos,
    skipped,
    hasMore: entries.length === SEARCH_PAGE_SIZE && page < SEARCH_MAX_PAGES,
  };
}

export async function openVideoUrl(
  input: string,
  config: RuntimeConfig,
  signal?: AbortSignal,
): Promise<Video> {
  const url = parseVideoUrl(input);
  const raw: unknown = JSON.parse(
    await runCommand(
      [...args(config), "--no-playlist", "--print", VIDEO_DETAIL_FIELDS, "--", url],
      { timeoutMs: config.timeoutSeconds * 1000, ...(signal ? { signal } : {}) },
    ),
  );
  signal?.throwIfAborted();
  const video = decodeVideo(raw, false, "upload_timestamp");
  if (!video || `https://www.youtube.com/watch?v=${video.id}` !== url)
    throw new Error("Video response has missing or mismatched identity");
  return { ...video, details_fetched_at: now() };
}

export function retainVideo(library: Library, video: Video): Library {
  return library.videos.some((existing) => existing.id === video.id)
    ? mergeVideoDetails(library, video)
    : { ...library, videos: [...library.videos, video] };
}

export function resultVideos(results: Video[], library: Library): Video[] {
  const local = new Map(library.videos.map((video) => [video.id, video]));
  return results.map((video) => local.get(video.id) ?? video);
}
