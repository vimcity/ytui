import { publishedSources, type PublishedSource } from "./publishedDate.js";

export type Channel = {
  id: string;
  name: string;
  url: string;
  refreshed_at: number;
};

export const decisions = ["watch", "read", "do", "skip"] as const;
export type Decision = (typeof decisions)[number];

export type Video = {
  id: string;
  channel_id: string;
  channel: string;
  title: string;
  duration: number | null;
  published: number | null;
  published_source?: PublishedSource;
  description?: string | null;
  view_count?: number | null;
  like_count?: number | null;
  comment_count?: number | null;
  thumbnail_url?: string | null;
  dearrow_thumbnail_url?: string | null;
  discovered_at?: number;
  details_fetched_at?: number | null;
  metadata_checked_at?: number | null;
  metadata_unavailable?: boolean;
  watched: boolean;
  later: boolean;
  dismissed: boolean;
  decision?: Decision | null;
  note?: string | null;
  liked?: boolean;
  history_events?: string[];
  import_sources?: string[];
  download?: { file: string; bytes: number; audio: boolean };
};

export type Library = {
  schema_version: number;
  channels: Channel[];
  videos: Video[];
  playlists: Record<string, string[]>;
};

export type View =
  | { kind: "inbox" }
  | { kind: "later" }
  | { kind: "watched" }
  | { kind: "liked" }
  | { kind: "history" }
  | { kind: "downloads" }
  | { kind: "all" }
  | { kind: "dismissed" }
  | { kind: "channel"; id: string }
  | { kind: "playlist"; name: string };

export const clean = (value: string, max: number) =>
  Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ""))
    .slice(0, max)
    .join("");
export const now = () => Math.floor(Date.now() / 1000);

export const emptyLibrary = (): Library => ({
  schema_version: 1,
  channels: [],
  videos: [],
  playlists: {},
});

export const loadLibrary = async (path: string): Promise<Library> => {
  try {
    const file = Bun.file(path);
    const library = (await file.json()) as Library;
    validateLibrary(library);
    return library;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    )
      return emptyLibrary();
    if (error instanceof SyntaxError) throw new Error(`Invalid library JSON in ${path}`);
    throw error;
  }
};

export const videoUrl = (video: Video) => `https://www.youtube.com/watch?v=${video.id}`;

export const durationLabel = (duration: number | null) => {
  if (duration === null || !Number.isFinite(duration)) return "--:--";
  const seconds = Math.max(0, Math.floor(duration));
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

export const compact = (value: number | null | undefined) => {
  if (value === null || value === undefined) return "?";
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
};

export const relativeDate = (timestamp: number | null) => {
  if (!timestamp) return "date unknown";
  if (timestamp > Date.now() / 1000) return "scheduled";
  const days = Math.max(0, Math.floor((Date.now() / 1000 - timestamp) / 86400));
  if (days === 0) return "today";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
};

export const visibleVideos = (library: Library, view: View, filter: string): Video[] => {
  const terms = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const predicates: ((video: Video) => boolean)[] = [];
  const text: string[] = [];
  for (const term of terms) {
    const flag = term.match(/^(saved|watched|liked|downloaded):(true|false)$/);
    const duration = term.match(/^duration:([<>])(\d+)(m|h|s)?$/);
    const date = term.match(/^(after|before):(\d{4}-\d{2}-\d{2})$/);
    if (flag) {
      const field = (
        { saved: "later", watched: "watched", liked: "liked", downloaded: "download" } as const
      )[flag[1] as "saved" | "watched" | "liked" | "downloaded"];
      predicates.push((video) => Boolean(video[field]) === (flag[2] === "true"));
    } else if (duration) {
      const limit =
        Number(duration[2]) * (duration[3] === "h" ? 3600 : duration[3] === "m" ? 60 : 1);
      predicates.push(
        (video) =>
          video.duration !== null &&
          (duration[1] === "<" ? video.duration < limit : video.duration > limit),
      );
    } else if (date) {
      const limit = Date.parse(date[2]!) / 1000;
      predicates.push(
        (video) =>
          Boolean(video.published) &&
          (date[1] === "after" ? video.published! >= limit : video.published! < limit),
      );
    } else if (term.startsWith("creator:"))
      predicates.push((video) => video.channel.toLowerCase().includes(term.slice(8)));
    else text.push(term);
  }
  const query = text.join(" ");
  const playlistIds = view.kind === "playlist" ? new Set(library.playlists[view.name] ?? []) : null;
  return library.videos
    .filter((video) => {
      const inView =
        view.kind === "inbox"
          ? !video.watched &&
            !video.dismissed &&
            library.channels.some((channel) => channel.id === video.channel_id)
          : view.kind === "later"
            ? video.later
            : view.kind === "watched"
              ? video.watched || Boolean(video.history_events?.length)
              : view.kind === "liked"
                ? video.liked === true
                : view.kind === "history"
                  ? Boolean(video.history_events?.length)
                  : view.kind === "downloads"
                    ? Boolean(video.download)
                    : view.kind === "dismissed"
                      ? video.dismissed
                      : view.kind === "channel"
                        ? video.channel_id === view.id
                        : view.kind === "playlist"
                          ? playlistIds?.has(video.id) === true
                          : true;
      return (
        inView &&
        predicates.every((match) => match(video)) &&
        (query.length === 0 || `${video.title} ${video.channel}`.toLowerCase().includes(query))
      );
    })
    .sort((left, right) => {
      if (view.kind === "history" || view.kind === "watched") {
        const time = (v: Video) =>
          v.history_events?.length
            ? Date.parse(v.history_events.at(-1)!)
            : (v.published ?? v.discovered_at ?? 0) * 1000;
        return time(right) - time(left) || left.id.localeCompare(right.id);
      }
      if (view.kind === "playlist")
        return (
          (library.playlists[view.name] ?? []).indexOf(left.id) -
          (library.playlists[view.name] ?? []).indexOf(right.id)
        );
      return (
        (right.published ?? 0) - (left.published ?? 0) ||
        (right.discovered_at ?? 0) - (left.discovered_at ?? 0) ||
        left.id.localeCompare(right.id)
      );
    });
};

export const validVideoId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{11}$/.test(value);
export const validChannelId = (value: unknown): value is string =>
  typeof value === "string" && /^UC[A-Za-z0-9_-]{22}$/.test(value);

export function validateLibrary(value: unknown): asserts value is Library {
  const fail = () => {
    throw new Error("Invalid or unsupported library; refusing to modify it");
  };
  if (!value || typeof value !== "object") fail();
  const library = value as Library;
  if (
    library.schema_version !== 1 ||
    !Array.isArray(library.channels) ||
    !Array.isArray(library.videos) ||
    !library.playlists ||
    typeof library.playlists !== "object" ||
    Array.isArray(library.playlists)
  )
    fail();
  const channels = new Set<string>();
  const videos = new Set<string>();
  for (const channel of library.channels) {
    if (
      !channel ||
      !validChannelId(channel.id) ||
      channels.has(channel.id) ||
      typeof channel.name !== "string" ||
      typeof channel.url !== "string" ||
      !Number.isFinite(channel.refreshed_at)
    )
      fail();
    channels.add(channel.id);
  }
  for (const video of library.videos) {
    if (
      !video ||
      !validVideoId(video.id) ||
      !(video.channel_id === "" || validChannelId(video.channel_id)) ||
      videos.has(video.id)
    )
      fail();
    videos.add(video.id);
    for (const field of ["title", "channel"] as const) if (typeof video[field] !== "string") fail();
    for (const field of ["watched", "later", "dismissed"] as const)
      if (typeof video[field] !== "boolean") fail();
    for (const field of [
      "duration",
      "published",
      "discovered_at",
      "details_fetched_at",
      "metadata_checked_at",
      "view_count",
      "like_count",
      "comment_count",
    ] as const) {
      const number = video[field];
      if (number != null && (!Number.isSafeInteger(number) || number < 0)) fail();
    }
    if (
      video.published_source !== undefined &&
      (!publishedSources.includes(video.published_source) || video.published == null)
    )
      fail();
    for (const field of ["description", "thumbnail_url", "dearrow_thumbnail_url"] as const)
      if (video[field] != null && typeof video[field] !== "string") fail();
    if (video.metadata_unavailable != null && typeof video.metadata_unavailable !== "boolean")
      fail();
    if (video.liked != null && typeof video.liked !== "boolean") fail();
    for (const field of ["history_events", "import_sources"] as const) {
      const entries = video[field];
      if (
        entries != null &&
        (!Array.isArray(entries) ||
          entries.some((entry) => typeof entry !== "string") ||
          new Set(entries).size !== entries.length)
      )
        fail();
    }
    if (video.history_events?.some((time) => !Number.isFinite(Date.parse(time)))) fail();
    if (video.download != null) {
      const d = video.download;
      if (
        !d ||
        typeof d.file !== "string" ||
        !new RegExp(`^downloads/${video.id}/media\\.[a-z0-9]{1,8}$`).test(d.file) ||
        !Number.isSafeInteger(d.bytes) ||
        d.bytes <= 0 ||
        typeof d.audio !== "boolean"
      )
        fail();
    }
    if (video.decision != null && !decisions.includes(video.decision)) fail();
    if (video.note != null) {
      if (typeof video.note !== "string" || Array.from(video.note).length > 2000) fail();
      const stripped = video.note.replace(
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
        "",
      );
      if (Array.from(stripped).join("") !== video.note) fail();
    }
  }
  for (const [name, ids] of Object.entries(library.playlists)) {
    if (
      !name.trim() ||
      name.length > 60 ||
      /[\x00-\x1f\x7f]/.test(name) ||
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !videos.has(id))
    )
      fail();
  }
}
