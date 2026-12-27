import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LibraryStore } from "./storage.js";
import { previewTakeout } from "./takeout.js";
import { loadRuntimeConfig } from "./config.js";
import { deleteDownload, downloadVideo, exportFeed } from "./media.js";
import { drainMetadata, indexMetadata, unresolvedVideos } from "./indexing.js";
import type { View } from "./model.js";
import { runNoteCli } from "./noteCli.js";

export async function runCli(
  args: string[],
  directory: string,
  configPath: string,
): Promise<boolean> {
  if (await runNoteCli(args, directory, configPath)) return true;
  if (
    !args.some((a) =>
      [
        "--index-metadata",
        "--import-takeout",
        "--delete-download",
        "--download",
        "--export-feed",
        "--export-library",
      ].includes(a),
    )
  )
    return false;
  const flags = new Map<string, string>();
  const booleans = new Set<string>();
  const valueFlags = [
    "--index-metadata",
    "--import-takeout",
    "--apply",
    "--delete-download",
    "--download",
    "--limit",
    "--export-feed",
    "--export-library",
  ];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flags.has(flag) || booleans.has(flag)) throw new Error(`Duplicate flag: ${flag}`);
    if (["--history", "--audio", "--drain"].includes(flag)) {
      booleans.add(flag);
      continue;
    }
    if (!valueFlags.includes(flag) || !args[i + 1] || args[i + 1]!.startsWith("--"))
      throw new Error(`Unknown/missing CLI option: ${flag}`);
    flags.set(flag, args[++i]!);
  }
  const actions = [
    "--index-metadata",
    "--import-takeout",
    "--delete-download",
    "--download",
    "--export-feed",
    "--export-library",
  ].filter((a) => flags.has(a));
  if (actions.length !== 1) throw new Error("Choose one CLI action");
  const action = actions[0]!;
  if (
    (booleans.has("--history") || (flags.has("--apply") && action !== "--delete-download")) &&
    action !== "--import-takeout"
  )
    throw new Error("--history/--apply require --import-takeout");
  if (booleans.has("--audio") && action !== "--download")
    throw new Error("--audio requires --download");
  if ((flags.has("--limit") || booleans.has("--drain")) && action !== "--index-metadata")
    throw new Error("--limit requires --index-metadata");
  const store = new LibraryStore(directory);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (action === "--index-metadata") {
      const scope = flags.get(action)!;
      const kinds: Record<string, View> = {
        all: { kind: "all" },
        later: { kind: "later" },
        liked: { kind: "liked" },
        history: { kind: "history" },
        watched: { kind: "watched" },
        downloads: { kind: "downloads" },
      };
      const view =
        kinds[scope] ??
        (scope.startsWith("playlist:") && Object.hasOwn(store.current.playlists, scope.slice(9))
          ? { kind: "playlist" as const, name: scope.slice(9) }
          : null);
      if (!view)
        throw new Error("Scope: later, all, liked, history, watched, downloads, or playlist:NAME");
      const total = unresolvedVideos(store.current, view).length;
      console.log(
        `Unresolved in chosen view: ${total}. Batches of at most 50; ${booleans.has("--drain") ? "continuing through the chosen view, skipping unavailable entries and stopping on provider errors" : "one batch"}. Metadata/image requests go to providers; output is counts only.`,
      );
      const options = {
        current: () => store.current,
        commit: (transform: (library: typeof store.current) => typeof store.current) => {
          store.update(transform);
        },
        view,
        limit: Number(flags.get("--limit") ?? 50),
        config: loadRuntimeConfig(configPath),
        directory,
        signal: controller.signal,
      };
      if (booleans.has("--drain"))
        await drainMetadata(options, (result) => console.log(JSON.stringify(result)));
      else console.log(JSON.stringify(await indexMetadata(options)));
      return true;
    }
    if (action === "--import-takeout") {
      const preview = await previewTakeout(
        store.current,
        flags.get(action)!,
        booleans.has("--history"),
      );
      console.log(
        JSON.stringify(
          {
            addedVideos: preview.added,
            updatedVideos: preview.updated,
            addedCreators: preview.creators,
            addedPlaylists: preview.playlists,
            skipped: preview.skipped,
            files: preview.files,
            warnings: preview.warnings,
            confirmation: preview.token,
          },
          null,
          2,
        ),
      );
      if (!flags.has("--apply")) {
        console.log(
          "Preview only. Repeat with --apply CONFIRMATION (and the same --history choice) to back up and commit. Close the TUI first.",
        );
        return true;
      }
      if (flags.get("--apply") !== preview.token)
        throw new Error(
          "Preview changed or token mismatched. Run preview again; library unchanged.",
        );
      const backup = join(directory, `library.backup-${Date.now()}.json`);
      let original: string;
      try {
        original = await readFile(store.path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        original = JSON.stringify(store.current);
      }
      await writeFile(backup, original, { flag: "wx", mode: 0o600 });
      controller.signal.throwIfAborted();
      store.update(() => preview.library);
      console.log(
        `Imported locally. Backup: ${backup}. History indicates visits, not completed viewing. No media fetched.`,
      );
    } else if (action === "--export-library") {
      await writeFile(flags.get(action)!, `${JSON.stringify(store.current, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      console.log("Library exported (existing files are never overwritten).");
    } else if (action === "--export-feed")
      console.log(await exportFeed(store.current, directory, flags.get(action)!));
    else {
      const video = store.current.videos.find((v) => v.id === flags.get(action));
      if (!video) throw new Error("Video is not in the library; save/import it first");
      const config = loadRuntimeConfig(configPath);
      if (action === "--delete-download") {
        if (flags.get("--apply") !== video.id)
          throw new Error(
            "Confirm deletion with --apply VIDEO_ID. Only this app's chosen download is deleted.",
          );
        await deleteDownload(video, directory);
        store.update((current) => ({
          ...current,
          videos: current.videos.map((v) => {
            if (v.id !== video.id) return v;
            const { download: _, ...rest } = v;
            return rest;
          }),
        }));
        console.log("Local download deleted; saved/watched state kept.");
      } else if (action === "--download") {
        const download = await downloadVideo(
          video,
          config,
          directory,
          booleans.has("--audio"),
          controller.signal,
        );
        controller.signal.throwIfAborted();
        store.update((current) => ({
          ...current,
          videos: current.videos.map((v) => (v.id === video.id ? { ...v, download } : v)),
        }));
        console.log(`Downloaded: ${join(directory, download.file)}`);
      }
    }
    return true;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    store.close();
  }
}
