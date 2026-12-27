import type { RuntimeConfig } from "./config.js";
import type { Video } from "./model.js";
import { cachedThumbnail, fetchThumbnail } from "./services.js";

export async function loadVisibleThumbnails(
  videos: Video[],
  config: RuntimeConfig,
  directory: string,
  signal: AbortSignal,
  result: (id: string, error: string | null) => void,
) {
  for (const video of videos) {
    signal.throwIfAborted();
    try {
      if (!cachedThumbnail(video, config, directory))
        await fetchThumbnail(video, config, directory, signal);
      signal.throwIfAborted();
      result(video.id, null);
    } catch (error) {
      if (signal.aborted) throw error;
      result(video.id, error instanceof Error ? error.message : String(error));
    }
  }
}
