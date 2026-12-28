import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadRuntimeConfig } from "../src/config.js";
import { decodeVideo } from "../src/search.js";
import { runCommand, stopAllCommands } from "../src/process.js";
import { fetchThumbnail } from "../src/services.js";
import { validateLibrary, validChannelId, type Library } from "../src/model.js";

if (process.argv[2] !== "--fetch")
  throw new Error("Explicit network opt-in required: bun run scripts/demo-data.ts --fetch OUTPUT");
const directory = resolve(process.argv[3] ?? "../target/demo-public");
mkdirSync(directory, { recursive: true });
const config = {
  ...loadRuntimeConfig(join(directory, "absent.toml")),
  thumbnailMode: "url" as const,
};
const handles = ["Vsauce", "CasuallyExplained", "kurzgesagt"];
const library: Library = { schema_version: 1, channels: [], videos: [], playlists: {} };
try {
  for (const handle of handles) {
    const source = `https://www.youtube.com/@${handle}/videos`;
    console.log(`Reading four public uploads: ${source}`);
    const data = JSON.parse(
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
          "4",
          "--socket-timeout",
          "15",
          "--retries",
          "1",
          "--extractor-retries",
          "1",
          "--dump-single-json",
          "--",
          source,
        ],
        { timeoutMs: 90000, outputLimit: 1024 * 1024 },
      ),
    );
    if (
      !validChannelId(data.channel_id) ||
      typeof data.channel !== "string" ||
      !Array.isArray(data.entries)
    )
      throw new Error(`Invalid public channel response: ${handle}`);
    library.channels.push({
      id: data.channel_id,
      name: data.channel,
      url: `https://www.youtube.com/channel/${data.channel_id}/videos`,
      refreshed_at: Math.floor(Date.now() / 1000),
    });
    for (const entry of data.entries.slice(0, 4)) {
      const video = decodeVideo({ ...entry, channel_id: data.channel_id, channel: data.channel });
      if (!video) throw new Error(`Invalid public video response: ${handle}`);
      library.videos.push(video);
      await fetchThumbnail(video, config, directory);
    }
  }
  validateLibrary(library);
  writeFileSync(join(directory, "library.json"), JSON.stringify(library, null, 2));
  writeFileSync(
    join(directory, "provenance.json"),
    JSON.stringify(
      {
        captured_at: new Date().toISOString(),
        sources: handles.map((handle) => `https://www.youtube.com/@${handle}/videos`),
        material:
          "Public flat upload metadata and YouTube thumbnails only. No video/audio, captions, cookies, or personal library.",
        date_metadata:
          "Flat provider-relative estimates requested with youtubetab:approximate_date; approximate dates are not exact upload times.",
        note: "Creator names/thumbnails belong to their respective owners. No affiliation or endorsement implied. Demo save/follow choices are staged.",
      },
      null,
      2,
    ),
  );
  console.log(`Cached ${library.videos.length} public uploads and thumbnails in ${directory}`);
} finally {
  await stopAllCommands();
}
