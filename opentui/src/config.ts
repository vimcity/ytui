import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export type RuntimeConfig = {
  ytDlp: string;
  mpv: string;
  curl: string;
  metadata: "rich" | "fast";
  format: string;
  commentsLimit: number;
  videosPerCreator: number;
  timeoutSeconds: number;
  refreshConcurrency: number;
  transcriptScript: string | null;
  thumbnailMode: "off" | "url" | "dearrow";
  imageProtocol: "auto" | "kitty" | "sixel" | "blocks";
  notesDirectory?: string;
  ai?: { endpoint: string; model: string; allowRemote: boolean };
  theme: string;
  colors: Record<string, string>;
};

export const themeNames = [
  "catppuccin-frappe",
  "catppuccin-mocha",
  "catppuccin-latte",
  "tokyo-night",
  "gruvbox",
];

export const loadRuntimeConfig = (path: string): RuntimeConfig => {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const data = Bun.TOML.parse(text) as Record<string, unknown>;
  const allowed = new Set([
    "theme",
    "metadata",
    "videos_per_creator",
    "timeout_seconds",
    "yt_dlp",
    "mpv",
    "curl",
    "format",
    "thumbnail_mode",
    "image_protocol",
    "transcript_script",
    "comments_limit",
    "refresh_concurrency",
    "colors",
    "ai",
    "notes_directory",
  ]);
  for (const key of Object.keys(data))
    if (!allowed.has(key)) throw new Error(`Unknown config setting: ${key}`);
  const string = (key: string, fallback: string) => {
    const value = data[key] ?? fallback;
    if (typeof value !== "string" || !value.trim())
      throw new Error(`${key} must be a nonempty string`);
    return value;
  };
  const number = (key: string, fallback: number, min: number, max: number) => {
    const value = data[key] ?? fallback;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new Error(`${key} must be an integer from ${min} to ${max}`);
    return value;
  };
  const choice = <T extends string>(key: string, fallback: T, choices: readonly T[]): T => {
    const value = string(key, fallback);
    if (!choices.includes(value as T))
      throw new Error(`${key} must be one of: ${choices.join(", ")}`);
    return value as T;
  };
  const overrides = data.colors ?? {};
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    throw new Error("colors must be a table");
  const colors: Record<string, string> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (
      !["background", "panel", "text", "muted", "accent", "green", "warning", "border"].includes(
        key,
      ) ||
      typeof value !== "string" ||
      !/^#?[\da-f]{6}$/i.test(value)
    )
      throw new Error(`Invalid color: ${key}`);
    colors[key] = value.startsWith("#") ? value : `#${value}`;
  }
  const protocol = choice("image_protocol", "auto", [
    "auto",
    "kitty",
    "sixel",
    "halfblocks",
    "blocks",
    "iterm2",
  ]);
  let ai: RuntimeConfig["ai"];
  if (data.ai !== undefined) {
    if (!data.ai || typeof data.ai !== "object" || Array.isArray(data.ai))
      throw new Error("ai must be a TOML table");
    const a = data.ai as Record<string, unknown>;
    if (
      Object.keys(a).some((k) => !["endpoint", "model", "allow_remote"].includes(k)) ||
      typeof a.endpoint !== "string" ||
      typeof a.model !== "string" ||
      !a.model.trim() ||
      (a.allow_remote !== undefined && typeof a.allow_remote !== "boolean")
    )
      throw new Error("ai requires endpoint, model, optional allow_remote");
    ai = { endpoint: a.endpoint, model: a.model, allowRemote: a.allow_remote === true };
  }
  const notesDirectory = string("notes_directory", join(homedir(), "Documents/org/yt-notes"));
  if (!isAbsolute(notesDirectory)) throw new Error("notes_directory must be an absolute path");
  return {
    notesDirectory,
    ...(ai ? { ai } : {}),
    ytDlp: string("yt_dlp", "yt-dlp"),
    mpv: string("mpv", "mpv"),
    curl: string("curl", "curl"),
    format: string("format", "bestvideo[height<=?1080]+bestaudio/best"),
    metadata: choice("metadata", "rich", ["rich", "fast"]),
    commentsLimit: number("comments_limit", 100, 1, 500),
    videosPerCreator: number("videos_per_creator", 15, 1, 50),
    timeoutSeconds: number("timeout_seconds", 90, 5, 300),
    refreshConcurrency: number("refresh_concurrency", 3, 1, 4),
    transcriptScript: data.transcript_script === undefined ? null : string("transcript_script", ""),
    thumbnailMode: choice("thumbnail_mode", "off", ["off", "url", "dearrow"]),
    imageProtocol: protocol === "halfblocks" || protocol === "iterm2" ? "blocks" : protocol,
    theme: choice("theme", "catppuccin-frappe", themeNames),
    colors,
  };
};
