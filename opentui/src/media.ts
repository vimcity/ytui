import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  statfs,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { RuntimeConfig } from "./config.js";
import { validVideoId, videoUrl, type Library, type Video } from "./model.js";
import { launchPlayer, runCommand } from "./process.js";
import { atomicWrite } from "./storage.js";

export async function localMedia(video: Video, directory: string): Promise<string | null> {
  if (!video.download) return null;
  if (
    !validVideoId(video.id) ||
    !new RegExp(`^downloads/${video.id}/media\\.[a-z0-9]{1,8}$`).test(video.download.file)
  )
    throw new Error("Unsafe downloaded-media reference");
  const path = resolve(directory, video.download.file);
  for (const part of [join(directory, "downloads"), join(directory, "downloads", video.id), path]) {
    try {
      if ((await lstat(part)).isSymbolicLink())
        throw new Error("Downloaded media must not be a symlink");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  const info = await lstat(path);
  if (!info.isFile() || info.size !== video.download.bytes)
    throw new Error("Downloaded media changed or is incomplete");
  return path;
}

export async function downloadVideo(
  video: Video,
  config: RuntimeConfig,
  directory: string,
  audio: boolean,
  signal: AbortSignal,
  onProgress?: (percent: string) => void,
): Promise<NonNullable<Video["download"]>> {
  if (!validVideoId(video.id)) throw new Error("Invalid video ID");
  if (await localMedia(video, directory)) return video.download!;
  const root = join(directory, "downloads");
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await lstat(root)).isSymbolicLink())
    throw new Error("Downloads directory must not be a symlink");
  const destination = join(root, video.id);
  try {
    if ((await lstat(destination)).isSymbolicLink())
      throw new Error("Download directory must not be a symlink");
    const manifest = JSON.parse(await readFile(join(destination, "manifest.json"), "utf8")) as {
      id: string;
      download: NonNullable<Video["download"]>;
    };
    if (
      manifest.id !== video.id ||
      !(await localMedia({ ...video, download: manifest.download }, directory))
    )
      throw new Error("Existing download is incomplete");
    return manifest.download;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      await lstat(destination);
      throw new Error("Existing download directory has no manifest; refusing to overwrite it");
    } catch (existsError) {
      if ((existsError as NodeJS.ErrnoException).code !== "ENOENT") throw existsError;
    }
  }
  const space = await statfs(root);
  if (Number(space.bavail) * Number(space.bsize) < 3 * 1024 ** 3)
    throw new Error("Downloads need at least 3 GiB free space (2 GiB file plus reserve)");
  let used = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const file of await readdir(join(root, entry.name))) {
      const info = await lstat(join(root, entry.name, file));
      if (info.isFile()) used += info.size;
    }
  }
  if (used + 2 * 1024 ** 3 > 20 * 1024 ** 3)
    throw new Error(
      "20 GiB download budget reached; remove chosen downloads explicitly before adding more",
    );
  const stage = await mkdtemp(join(root, ".download-"));
  try {
    await runCommand(
      [
        config.ytDlp,
        "--ignore-config",
        "--no-playlist",
        "--no-warnings",
        "--newline",
        "--progress",
        "--progress-template",
        "download:%(progress._percent_str)s",
        "--no-overwrites",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--max-filesize",
        "2G",
        "--format",
        audio ? "bestaudio/best" : config.format,
        "--output",
        join(stage, "media.%(ext)s"),
        "--",
        videoUrl(video),
      ],
      {
        timeoutMs: 30 * 60 * 1000,
        signal,
        onOutput: (chunk) => {
          const percent = chunk.match(/(\d+(?:\.\d+)?)%/);
          if (percent) onProgress?.(`${percent[1]}%`);
        },
      },
    );
    signal.throwIfAborted();
    const entries = await readdir(stage);
    const names = entries.filter((name) => /^media\.[a-z0-9]{1,8}$/.test(name));
    if (names.length !== 1 || entries.some((name) => name.endsWith(".part")))
      throw new Error("Download did not produce one complete media file");
    const name = names[0]!;
    const info = await lstat(join(stage, name));
    if (!info.isFile() || info.size < 1 || info.size > 2 * 1024 ** 3)
      throw new Error("Downloaded file is empty or exceeds 2 GiB");
    await chmod(join(stage, name), 0o600);
    try {
      await lstat(destination);
      throw new Error("A download directory already exists; refusing to overwrite it");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const download = { file: `downloads/${video.id}/${name}`, bytes: info.size, audio };
    atomicWrite(join(stage, "manifest.json"), JSON.stringify({ id: video.id, download }));
    const media = await open(join(stage, name), "r");
    try {
      await media.sync();
    } finally {
      await media.close();
    }
    signal.throwIfAborted();
    await rename(stage, destination);
    const parent = await open(root, "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
    return download;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function playMedia(
  video: Video,
  config: RuntimeConfig,
  directory: string,
  audio: boolean,
  onExit: (error: string | null) => void,
) {
  const file = await localMedia(video, directory);
  if (video.download && !file)
    throw new Error(
      "Downloaded file is missing. Download again explicitly; no automatic streaming fallback.",
    );
  const resume = join(directory, "resume");
  await mkdir(resume, { recursive: true, mode: 0o700 });
  const args = [
    config.mpv,
    "--no-config",
    "--no-terminal",
    "--keep-open=no",
    "--save-position-on-quit=yes",
    "--resume-playback=yes",
    `--watch-later-directory=${resume}`,
  ];
  if (audio) args.push("--no-video");
  else args.push("--ontop=yes");
  if (!file)
    args.push(
      "--ytdl=yes",
      "--ytdl-raw-options=ignore-config=",
      `--script-opts-append=ytdl_hook-ytdl_path=${config.ytDlp}`,
      `--ytdl-format=${audio ? "bestaudio/best" : config.format}`,
    );
  args.push("--", file ?? videoUrl(video));
  launchPlayer(args, onExit);
}

const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!,
  );
export async function exportFeed(
  library: Library,
  directory: string,
  base: string,
): Promise<string> {
  const url = new URL(base);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Feed base must be an HTTP(S) URL without credentials/query/fragment");
  const prefix = url.href.endsWith("/") ? url.href : `${url.href}/`;
  const items: string[] = [];
  for (const video of library.videos) {
    if (!video.download || !(await localMedia(video, directory))) continue;
    const link = prefix + video.download.file.split("/").map(encodeURIComponent).join("/");
    const ext = video.download.file.split(".").at(-1);
    const mime =
      (
        {
          mp4: "video/mp4",
          m4a: "audio/mp4",
          mp3: "audio/mpeg",
          webm: video.download.audio ? "audio/webm" : "video/webm",
          opus: "audio/ogg",
          ogg: "audio/ogg",
          mkv: "video/x-matroska",
        } as Record<string, string>
      )[ext!] ?? "application/octet-stream";
    items.push(
      `<item><guid isPermaLink="false">${video.id}</guid><title>${xml(video.title)}</title><link>${videoUrl(video)}</link><enclosure url="${xml(link)}" length="${video.download.bytes}" type="${mime}"/></item>`,
    );
  }
  if (!items.length) throw new Error("No completed local downloads to export");
  const path = join(directory, "podcast.xml");
  atomicWrite(
    path,
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>ytui selected media</title><description>User-selected local downloads</description><link>${xml(prefix)}</link>${items.join("")}</channel></rss>\n`,
  );
  return path;
}

export async function deleteDownload(video: Video, directory: string): Promise<void> {
  if (!video.download) throw new Error("No download is recorded");
  await localMedia(video, directory);
  const folder = join(directory, "downloads", video.id);
  let entries: string[];
  try {
    entries = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!entries.length) {
    await rmdir(folder);
    return;
  }
  if (entries.some((name) => ![basename(video.download!.file), "manifest.json"].includes(name)))
    throw new Error("Download directory contains unrelated files; refusing deletion");
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")) as {
    id: string;
    download: Video["download"];
  };
  if (manifest.id !== video.id || manifest.download?.file !== video.download.file)
    throw new Error("Download manifest mismatch; refusing deletion");
  await rm(join(directory, video.download.file), { force: true });
  await rm(join(folder, "manifest.json"));
  await rmdir(folder);
}
