import type { RuntimeConfig } from "./config.js";
import type { Channel } from "./model.js";
import { refreshChannel } from "./services.js";

type Result = Awaited<ReturnType<typeof refreshChannel>>;
export type RefreshProgress = {
  total: number;
  completed: number;
  active: string[];
  newVideos: number;
  existingVideos: number;
};

export const refreshCreators = async (
  channels: Channel[],
  config: RuntimeConfig,
  signal: AbortSignal,
  callbacks: {
    onResult: (result: Result) => { added: number; existing: number };
    onProgress: (progress: RefreshProgress) => void;
  },
): Promise<RefreshProgress> => {
  if (
    !Number.isInteger(config.refreshConcurrency) ||
    config.refreshConcurrency < 1 ||
    config.refreshConcurrency > 4
  )
    throw new Error("refresh_concurrency must be 1–4");
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const active = new Map<string, string>();
  let next = 0;
  let completed = 0;
  let newVideos = 0;
  let existingVideos = 0;
  let failure: unknown;
  let failed = false;
  const snapshot = (): RefreshProgress => ({
    total: channels.length,
    completed,
    active: [...active.values()],
    newVideos,
    existingVideos,
  });
  const progress = () => callbacks.onProgress(snapshot());
  const worker = async () => {
    while (!controller.signal.aborted && next < channels.length) {
      const channel = channels[next++]!;
      active.set(channel.id, channel.name);
      try {
        progress();
        const result = await refreshChannel(channel, config, controller.signal);
        controller.signal.throwIfAborted();
        // Commits run on the main JS thread and must read the latest library state.
        const counts = callbacks.onResult(result);
        completed++;
        newVideos += counts.added;
        existingVideos += counts.existing;
        active.delete(channel.id);
        progress();
      } catch (error) {
        if (!failed && !signal.aborted) {
          failed = true;
          failure = error;
        }
        controller.abort(error);
      } finally {
        active.delete(channel.id);
      }
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(channels.length, config.refreshConcurrency) }, worker),
    );
    signal.throwIfAborted();
    if (failed)
      throw new Error(
        `Refresh stopped after ${completed}/${channels.length} creators; completed updates kept. ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    return snapshot();
  } finally {
    signal.removeEventListener("abort", abort);
  }
};
