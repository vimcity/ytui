import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  clean,
  type Channel,
  type Library,
  now,
  validChannelId,
  validVideoId,
  type Video,
  videoUrl,
} from "./model.js";
import type { RuntimeConfig } from "./config.js";
import { runCommand, launchPlayer } from "./process.js";
import { atomicWrite } from "./storage.js";
import { decodePublishedDate, mergePublishedDate } from "./publishedDate.js";

export { loadRuntimeConfig, type RuntimeConfig } from "./config.js";
export { stopAllCommands, stopPlayer } from "./process.js";

const integer = (value: unknown) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER
    ? Math.floor(value)
    : null;
const commandOptions = (config: RuntimeConfig, signal?: AbortSignal) => ({
  timeoutMs: config.timeoutSeconds * 1000,
  ...(signal ? { signal } : {}),
});

export const refreshChannel = async (
  channel: Channel,
  config: RuntimeConfig,
  signal?: AbortSignal,
  feed: "videos" | "shorts" = "videos",
): Promise<{ channel: Channel; videos: Video[] }> => {
  if (!validChannelId(channel.id)) throw new Error("Invalid creator ID");
  const args = [
    config.ytDlp,
    "--ignore-config",
    "--no-warnings",
    "--skip-download",
    "--dump-single-json",
    "--socket-timeout",
    "15",
    "--retries",
    "1",
    "--extractor-retries",
    "1",
    "--playlist-end",
    String(config.videosPerCreator),
    "--extractor-args",
    "youtubetab:approximate_date",
  ];
  // Discovery must never expand every upload into formats/subtitles/stream URLs.
  args.push("--flat-playlist");
  args.push("--", `https://www.youtube.com/channel/${channel.id}/${feed}`);
  const root: unknown = JSON.parse(await runCommand(args, commandOptions(config, signal)));
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new Error("Invalid creator response");
  const data = root as Record<string, unknown>;
  if (data.channel_id !== channel.id || !Array.isArray(data.entries))
    throw new Error("Creator response has a different identity or missing upload list");
  const channelName = clean(typeof data.channel === "string" ? data.channel : channel.name, 200);
  const videos: Video[] = [];
  for (const raw of data.entries.slice(0, config.videosPerCreator)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (!validVideoId(entry.id) || videos.some((video) => video.id === entry.id)) continue;
    videos.push({
      id: entry.id,
      channel_id: channel.id,
      channel: channelName,
      title: clean(typeof entry.title === "string" ? entry.title : "Untitled video", 500),
      duration: integer(entry.duration),
      ...decodePublishedDate(entry, "approximate"),
      discovered_at: now(),
      description:
        typeof entry.description === "string" ? cleanMultiline(entry.description, 10_000) : null,
      view_count: integer(entry.view_count),
      like_count: integer(entry.like_count),
      comment_count: integer(entry.comment_count),
      thumbnail_url: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
      watched: false,
      later: false,
      dismissed: false,
    });
  }
  return { channel: { ...channel, name: channelName, refreshed_at: now() }, videos };
};

export const mergeRefresh = (
  library: Library,
  result: { channel: Channel; videos: Video[] },
): Library => {
  const channels = library.channels.some((channel) => channel.id === result.channel.id)
    ? library.channels.map((channel) =>
        channel.id === result.channel.id ? result.channel : channel,
      )
    : [...library.channels, result.channel];
  const incoming = new Map(result.videos.map((video) => [video.id, video]));
  const videos = library.videos.map((existing) => {
    const update = incoming.get(existing.id);
    return update ? mergeVideo(existing, update) : existing;
  });
  const known = new Set(library.videos.map((video) => video.id));
  return {
    ...library,
    channels,
    videos: [...videos, ...result.videos.filter((video) => !known.has(video.id))],
  };
};

const mergeVideo = (existing: Video, update: Video): Video => {
  // Sparse discovery and delayed detail jobs must preserve current user-owned state.
  const fields = [
    "channel_id",
    "channel",
    "title",
    "duration",
    "description",
    "view_count",
    "like_count",
    "comment_count",
    "thumbnail_url",
    "dearrow_thumbnail_url",
    "details_fetched_at",
    "metadata_checked_at",
    "metadata_unavailable",
  ] as const;
  const metadata = Object.fromEntries(
    fields
      .filter((field) => update[field] !== null && update[field] !== undefined)
      .map((field) => [field, update[field]]),
  );
  const { published_source: _source, ...current } = existing;
  return {
    ...current,
    ...metadata,
    ...mergePublishedDate(existing, update),
    discovered_at: existing.discovered_at ?? update.discovered_at ?? now(),
  } as Video;
};

export const mergeVideoDetails = (library: Library, video: Video): Library => ({
  ...library,
  videos: library.videos.map((existing) =>
    existing.id === video.id ? mergeVideo(existing, video) : existing,
  ),
});

export const VIDEO_DETAIL_FIELDS =
  "%(.{id,channel_id,channel,title,duration,timestamp,release_timestamp,upload_date,description,view_count,like_count,comment_count})j";
export const DETAILS_MAX_AGE_SECONDS = 24 * 60 * 60;

export const fetchVideoDetails = async (
  video: Video,
  config: RuntimeConfig,
  signal?: AbortSignal,
  force = false,
): Promise<{ video: Video; cached: boolean }> => {
  if (!validVideoId(video.id) || !(video.channel_id === "" || validChannelId(video.channel_id)))
    throw new Error("Invalid video identity");
  const fetched = video.details_fetched_at;
  if (!force && fetched != null && fetched <= now() && now() - fetched < DETAILS_MAX_AGE_SECONDS)
    return { video, cached: true };
  const args = [
    config.ytDlp,
    "--ignore-config",
    "--no-warnings",
    "--skip-download",
    "--no-playlist",
    "--socket-timeout",
    "15",
    "--retries",
    "1",
    "--extractor-retries",
    "1",
    "--print",
    VIDEO_DETAIL_FIELDS,
    "--",
    videoUrl(video),
  ];
  const raw: unknown = JSON.parse(await runCommand(args, commandOptions(config, signal)));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid video details response");
  const data = raw as Record<string, unknown>;
  if (
    data.id !== video.id ||
    !validChannelId(data.channel_id) ||
    (video.channel_id !== "" && data.channel_id !== video.channel_id)
  )
    throw new Error("Video details response has a different identity");
  return {
    cached: false,
    video: {
      ...video,
      channel_id: data.channel_id as string,
      title: typeof data.title === "string" ? clean(data.title, 500) : video.title,
      channel: typeof data.channel === "string" ? clean(data.channel, 200) : video.channel,
      duration: integer(data.duration) ?? video.duration,
      ...mergePublishedDate(video, decodePublishedDate(data, "upload_timestamp")),
      description:
        typeof data.description === "string"
          ? cleanMultiline(data.description, 10_000)
          : (video.description ?? null),
      view_count: integer(data.view_count) ?? video.view_count ?? null,
      like_count: integer(data.like_count) ?? video.like_count ?? null,
      comment_count: integer(data.comment_count) ?? video.comment_count ?? null,
      details_fetched_at: now(),
      metadata_checked_at: now(),
      metadata_unavailable: false,
    },
  };
};

export const playVideo = (
  video: Video,
  config: RuntimeConfig,
  audioOnly = false,
  onExit: (error: string | null) => void = () => {},
) => {
  if (!validVideoId(video.id)) throw new Error("Invalid video ID");
  const args = [
    config.mpv,
    "--no-config",
    "--no-terminal",
    "--ytdl=yes",
    "--ytdl-raw-options=ignore-config=",
    `--script-opts-append=ytdl_hook-ytdl_path=${config.ytDlp}`,
    "--keep-open=no",
    "--cache=yes",
    `--ytdl-format=${audioOnly ? "bestaudio/best" : config.format}`,
  ];
  if (audioOnly) args.push("--no-video");
  else args.push("--ontop=yes");
  args.push("--", videoUrl(video));
  launchPlayer(args, onExit);
};

export const cleanMultiline = (text: string, max: number) =>
  text
    .split("\n")
    .map((line) => clean(line, max))
    .join("\n")
    .slice(0, max);

export const vttToText = (vtt: string, includeTimestamps = false): string => {
  const lines: string[] = [];
  let previousText = "";
  let sentence = "";
  let previousEnd = 0;
  const seconds = (timestamp: string) => {
    const parts = timestamp.replace(",", ".").split(":").map(Number);
    return parts.length === 3
      ? parts[0]! * 3600 + parts[1]! * 60 + parts[2]!
      : parts[0]! * 60 + parts[1]!;
  };
  const flush = () => {
    if (sentence) lines.push(sentence);
    sentence = "";
  };
  for (const block of vtt.replace(/\r/g, "").split(/\n\s*\n/)) {
    const cue = block.split("\n");
    const timing = cue.findIndex((line) => /^\s*(?:\d+:)?\d{2}:\d{2}[.,]\d{3}\s+-->/.test(line));
    if (timing < 0 || /^(NOTE|STYLE|REGION)\b/.test(cue[0] ?? "")) continue;
    const text = cleanMultiline(
      cue
        .slice(timing + 1)
        .join(" ")
        .replace(/<[^>]*>/g, "")
        .replace(
          /&(amp|lt|gt|quot|apos|nbsp);/g,
          (_, entity: string) =>
            ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[entity] ?? "",
        ),
      100_000,
    ).trim();
    if (!text || text === previousText) continue;
    const range = cue[timing]!.match(
      /^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/,
    );
    const start = range ? seconds(range[1]!) : 0;
    const end = range ? seconds(range[2]!) : start;
    if (includeTimestamps) lines.push(`[${range?.[1] ?? "unknown"}] ${text}`);
    else {
      if (sentence && start - previousEnd > 1.5) flush();
      sentence = sentence ? `${sentence} ${text}` : text;
      if (/[.!?]["'”’)]*$/.test(text)) flush();
    }
    previousText = text;
    previousEnd = end;
  }
  flush();
  return lines.join("\n");
};

export const exportTranscript = async (
  video: Video,
  config: RuntimeConfig,
  outputDir: string,
  signal?: AbortSignal,
  runScript = true,
  includeTimestamps = false,
) => {
  if (!validVideoId(video.id)) throw new Error("Invalid video ID");
  const temporary = await mkdtemp(join(tmpdir(), "ytui-captions-"));
  try {
    const template = `${temporary}/${video.id}.%(ext)s`;
    await runCommand(
      [
        config.ytDlp,
        "--ignore-config",
        "--no-warnings",
        "--no-playlist",
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs",
        "en.*,en",
        "--sub-format",
        "vtt",
        "--output",
        template,
        "--",
        videoUrl(video),
      ],
      commandOptions(config, signal),
    );
    signal?.throwIfAborted();
    const source = (await readdir(temporary))
      .filter((name) => name.startsWith(`${video.id}.en`) && name.endsWith(".vtt"))
      .sort()[0];
    if (!source) throw new Error("No English captions were returned");
    const path = join(temporary, source);
    if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error("Caption file exceeds 16 MiB");
    const text = vttToText(await readFile(path, "utf8"), includeTimestamps);
    if (!text) throw new Error("Caption file contains no timed text");
    const output = join(outputDir, `${video.id}.txt`);
    atomicWrite(
      output,
      `Title: ${clean(video.title, 500)}\nChannel: ${clean(video.channel, 200)}\nURL: ${videoUrl(video)}\nCaption source: ${source}\n\n${text}\n`,
    );
    if (config.transcriptScript && runScript) {
      try {
        const summary = await runCommand(
          [config.transcriptScript, output, videoUrl(video)],
          commandOptions(config, signal),
        );
        if (summary.trim())
          atomicWrite(
            join(outputDir, `${video.id}-summary.txt`),
            cleanMultiline(summary, 1_000_000),
          );
      } catch (error) {
        throw new Error(`Transcript saved at ${output}; summarizer failed: ${String(error)}`);
      }
    }
    return output;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
};

export const exportComments = async (
  video: Video,
  config: RuntimeConfig,
  outputDir: string,
  signal?: AbortSignal,
) => {
  if (!validVideoId(video.id)) throw new Error("Invalid video ID");
  const stdout = await runCommand(
    [
      config.ytDlp,
      "--ignore-config",
      "--no-warnings",
      "--skip-download",
      "--write-comments",
      "--print",
      "%(.{id,comments})j",
      "--no-playlist",
      "--extractor-args",
      `youtube:max_comments=${config.commentsLimit};comment_sort=top`,
      "--socket-timeout",
      "15",
      "--retries",
      "1",
      "--",
      videoUrl(video),
    ],
    commandOptions(config, signal),
  );
  const root = JSON.parse(stdout) as Record<string, unknown>;
  if (!root || !Array.isArray(root.comments)) throw new Error("No comments were returned");
  const lines = [
    `Title: ${clean(video.title, 500)}`,
    `URL: ${videoUrl(video)}`,
    `Sample: up to ${config.commentsLimit} comments, sorted by YouTube top order; not a representative consensus.`,
    "",
  ];
  let count = 0;
  for (const raw of root.comments.slice(0, config.commentsLimit)) {
    if (!raw || typeof raw !== "object") continue;
    const comment = raw as Record<string, unknown>;
    const body = typeof comment.text === "string" ? cleanMultiline(comment.text, 2_000) : "";
    if (body) {
      count++;
      lines.push(
        `${typeof comment.author === "string" ? clean(comment.author, 200) : "Unknown author"} · ${integer(comment.like_count) ?? "?"} likes`,
        body,
        "",
      );
    }
  }
  if (!count) throw new Error("Comments were unavailable or empty");
  const output = join(outputDir, `${video.id}-comments.txt`);
  atomicWrite(output, `${lines.join("\n")}\n`);
  return output;
};

export const cachedThumbnail = (
  video: Video,
  config: RuntimeConfig,
  directory: string,
): string | null => {
  if (config.thumbnailMode === "off") return null;
  const path = join(directory, "thumbnails", `${video.id}-${config.thumbnailMode}.img`);
  if (existsSync(path)) return path;
  if (config.thumbnailMode === "dearrow") {
    const fallback = join(directory, "thumbnails", `${video.id}-dearrow-fallback.img`);
    if (existsSync(fallback)) return fallback;
  }
  return null;
};

export const fetchThumbnail = async (
  video: Video,
  config: RuntimeConfig,
  directory: string,
  signal?: AbortSignal,
  reload = false,
): Promise<string> => {
  if (!validVideoId(video.id) || config.thumbnailMode === "off")
    throw new Error("Thumbnails are disabled or video ID is invalid");
  const cached = cachedThumbnail(video, config, directory);
  if (cached && !reload) return cached;
  const destination = join(directory, "thumbnails", `${video.id}-${config.thumbnailMode}.img`);
  const url =
    config.thumbnailMode === "dearrow"
      ? `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=${video.id}`
      : `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
  // Only an empty successful DeArrow response permits the user-approved original-image fallback.
  const temporary = await mkdtemp(join(tmpdir(), "ytui-image-"));
  try {
    const file = join(temporary, "image");
    await runCommand(
      [
        config.curl,
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--proto",
        "=https",
        "--connect-timeout",
        "10",
        "--max-time",
        "15",
        "--max-filesize",
        "8388608",
        "--output",
        file,
        "--",
        url,
      ],
      commandOptions(config, signal),
    );
    if ((await stat(file)).size > 8 * 1024 * 1024) throw new Error("Thumbnail exceeds 8 MiB");
    const bytes = await readFile(file);
    signal?.throwIfAborted();
    if (!bytes.length) {
      if (config.thumbnailMode !== "dearrow")
        throw new Error("Thumbnail service returned no image");
      signal?.throwIfAborted();
      const original = await fetchThumbnail(
        video,
        { ...config, thumbnailMode: "url" },
        directory,
        signal,
        reload,
      );
      signal?.throwIfAborted();
      const fallback = join(directory, "thumbnails", `${video.id}-dearrow-fallback.img`);
      atomicWrite(fallback, await readFile(original));
      await rm(destination, { force: true });
      return fallback;
    }
    atomicWrite(destination, bytes);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
};

export async function resolveCreator(
  input: string,
  config: RuntimeConfig,
  signal: AbortSignal,
): Promise<Channel> {
  const url = new URL(input);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)
  )
    throw new Error("Use a YouTube creator URL");
  const path = url.pathname.replace(/\/$/, "").replace(/\/videos$/, "");
  if (
    !/^\/(?:c|user)\/[^/?#]+$/.test(path) &&
    !/^\/@[^/?#]+$/.test(path) &&
    !/^\/channel\/UC[\w-]{22}$/.test(path)
  )
    throw new Error("Use a creator @handle or /channel/UC_ID URL");
  const raw: unknown = JSON.parse(
    await runCommand(
      [
        config.ytDlp,
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--flat-playlist",
        "--playlist-end",
        "1",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--extractor-retries",
        "1",
        "--dump-single-json",
        "--",
        `https://www.youtube.com${path}/videos`,
      ],
      commandOptions(config, signal),
    ),
  );
  if (!raw || typeof raw !== "object") throw new Error("Invalid creator response");
  const data = raw as Record<string, unknown>;
  const expected = path.startsWith("/channel/") ? path.slice(9) : null;
  if (!validChannelId(data.channel_id) || (expected && data.channel_id !== expected))
    throw new Error("Missing or mismatched creator identity");
  return {
    id: data.channel_id,
    name: typeof data.channel === "string" ? clean(data.channel, 200) : "Unknown creator",
    url: `https://www.youtube.com/channel/${data.channel_id}/videos`,
    refreshed_at: 0,
  };
}
