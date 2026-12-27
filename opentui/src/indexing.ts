import type { RuntimeConfig } from "./config.js";
import { now, visibleVideos, type Library, type Video, type View } from "./model.js";
import { fetchThumbnail, fetchVideoDetails, mergeVideoDetails } from "./services.js";

export const INDEX_LIMIT = 50;
export function unresolvedVideos(library: Library, view: View, filter = ""): Video[] {
  return visibleVideos(library, view, filter).filter(
    (v) =>
      !v.details_fetched_at &&
      !(
        v.metadata_checked_at &&
        v.metadata_checked_at <= now() &&
        now() - v.metadata_checked_at < 86400
      ),
  );
}
export type IndexProgress = {
  total: number;
  resolved: number;
  failed: number;
  imagesFailed: number;
  remaining: number;
  stopped: boolean;
  failureKind?: "unavailable" | "record" | "provider";
};

export async function indexMetadata(options: {
  current: () => Library;
  commit: (transform: (library: Library) => Library) => void;
  view: View;
  filter?: string;
  limit?: number;
  config: RuntimeConfig;
  directory: string;
  signal: AbortSignal;
  progress?: (counts: IndexProgress) => void;
}): Promise<IndexProgress> {
  const { config, directory, signal } = options;
  const limit = options.limit ?? INDEX_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > INDEX_LIMIT)
    throw new Error("Metadata batch limit must be 1–50");
  const candidates = unresolvedVideos(options.current(), options.view, options.filter);
  const batch = candidates.slice(0, limit);
  const counts: IndexProgress = {
    total: batch.length,
    resolved: 0,
    failed: 0,
    imagesFailed: 0,
    remaining: candidates.length,
    stopped: false,
  };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  let cursor = 0;
  const report = () => {
    counts.remaining = unresolvedVideos(options.current(), options.view, options.filter).length;
    options.progress?.({ ...counts });
  };
  try {
    signal.throwIfAborted();
    report();
    const worker = async () => {
      while (!controller.signal.aborted) {
        const video = batch[cursor++];
        if (!video) return;
        let result: Awaited<ReturnType<typeof fetchVideoDetails>>;
        try {
          result = await fetchVideoDetails(video, config, controller.signal);
          if (!result.video.title.trim() || result.video.title === "Unknown title (imported)")
            throw new Error("Title was not returned");
        } catch (error) {
          if (controller.signal.aborted) return;
          const text = error instanceof Error ? error.message : String(error);
          counts.failureKind = /different identity|Invalid video identity/i.test(text)
            ? "record"
            : /private video|video (?:is )?unavailable|video has been removed|deleted video|video (?:is )?not available|members.only video|confirm your age|age.restricted|may be inappropriate for some users|not made this video available in your country/i.test(
                  text,
                )
              ? "unavailable"
              : "provider";
          options.commit((library) => ({
            ...library,
            videos: library.videos.map((v) =>
              v.id === video.id
                ? { ...v, metadata_checked_at: now(), metadata_unavailable: true }
                : v,
            ),
          }));
          counts.failed++;
          counts.stopped = true;
          controller.abort();
          report();
          return;
        }
        if (controller.signal.aborted) return;
        options.commit((library) =>
          mergeVideoDetails(library, {
            ...result.video,
            metadata_checked_at: now(),
            metadata_unavailable: false,
          }),
        );
        counts.resolved++;
        report();
        if (config.thumbnailMode !== "off" && !controller.signal.aborted) {
          try {
            await fetchThumbnail(video, config, directory, controller.signal);
          } catch {
            if (!controller.signal.aborted) counts.imagesFailed++;
          }
          report();
        }
      }
    };
    const guarded = async () => {
      try {
        await worker();
      } catch (error) {
        controller.abort();
        throw error;
      }
    };
    const settled = await Promise.allSettled([guarded(), guarded()]);
    const failure = settled.find((entry) => entry.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    signal.throwIfAborted();
    return { ...counts };
  } finally {
    controller.abort();
    signal.removeEventListener("abort", cancel);
  }
}

export async function drainMetadata(
  options: Parameters<typeof indexMetadata>[0],
  batch: (counts: IndexProgress) => void,
): Promise<void> {
  const maximumBatches =
    unresolvedVideos(options.current(), options.view, options.filter).length + 1;
  for (let i = 0; i < maximumBatches; i++) {
    options.signal.throwIfAborted();
    const result = await indexMetadata(options);
    batch(result);
    if (!result.remaining || (result.stopped && result.failureKind === "provider")) return;
    if (!result.resolved && !result.failed) return;
  }
}
