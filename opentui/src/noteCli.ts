import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { loadRuntimeConfig } from "./config.js";
import { extractVideo, saveTranscriptNote } from "./extract.js";
import { validateLibrary, type Library } from "./model.js";
import { NoteQueue, readNoteQueue } from "./noteQueue.js";
import { retryNoteQueue } from "./noteQueueOps.js";
import { startNoteWorker } from "./noteLauncher.js";
import { runNoteWorker } from "./noteWorker.js";

const actions = [
  "--enqueue-summary",
  "--enqueue-transcript",
  "--notes-status",
  "--notes-pause",
  "--notes-resume",
  "--notes-worker",
  "--summarize",
  "--ask",
];

async function readLibrary(directory: string): Promise<Library> {
  const path = join(directory, "library.json");
  if ((await stat(path)).size > 64 * 1024 * 1024)
    throw new Error("Library exceeds the note CLI input limit");
  const library: unknown = JSON.parse(await readFile(path, "utf8"));
  validateLibrary(library);
  return library as Library;
}

export async function runNoteCli(
  args: string[],
  directory: string,
  configPath: string,
): Promise<boolean> {
  if (!args.some((argument) => actions.includes(argument))) return false;
  const action = args[0]!;
  if (!actions.includes(action)) throw new Error("Choose one note CLI action; see --help");
  const videoAction = [
    "--enqueue-summary",
    "--enqueue-transcript",
    "--summarize",
    "--ask",
  ].includes(action);
  if (
    action === "--ask"
      ? args.length !== 4 || args[2] !== "--question" || !args[3]?.trim()
      : args.length !== (videoAction ? 2 : 1)
  )
    throw new Error("Invalid note CLI arguments; see --help");
  if (action === "--notes-worker") {
    await runNoteWorker(directory, (video, kind, signal) => {
      const config = loadRuntimeConfig(readNoteQueue(directory).config_path ?? configPath);
      return kind === "summary"
        ? extractVideo(video, config, directory, null, signal)
        : saveTranscriptNote(video, config, directory, signal);
    });
    return true;
  }
  if (action === "--summarize" || action === "--ask") {
    const library = await readLibrary(directory);
    const video = library.videos.find((entry) => entry.id === args[1]);
    if (!video) throw new Error("Video is not in the library; save/import it first");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
      console.log(
        await extractVideo(
          video,
          loadRuntimeConfig(configPath),
          directory,
          action === "--ask" ? args[3]! : null,
          controller.signal,
        ),
      );
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
    return true;
  }
  const queue = new NoteQueue(
    directory,
    () => {
      startNoteWorker(directory, configPath);
    },
    () => {},
    configPath,
  );
  try {
    if (videoAction) {
      const library = await readLibrary(directory);
      const video = library.videos.find((entry) => entry.id === args[1]);
      if (!video) throw new Error("Video is not in the library; save/import it first");
      const count = await retryNoteQueue(() =>
        queue.enqueue([video], action === "--enqueue-summary" ? "summary" : "transcript"),
      );
      console.log(
        `${count} note job(s) queued. Worker continues after this command exits; --notes-status shows results.`,
      );
    } else if (action === "--notes-pause") {
      await retryNoteQueue(() => queue.pause());
      console.log(
        "Note queue paused; active work is being cancelled. --notes-resume restarts pending jobs.",
      );
    } else if (action === "--notes-resume") {
      await retryNoteQueue(() => queue.resume());
      console.log("Note worker requested.");
    } else
      console.log(
        JSON.stringify(
          {
            paused: queue.paused,
            workerRunning: queue.workerRunning,
            configPath: readNoteQueue(directory).config_path ?? null,
            ...(queue.error ? { error: queue.error } : {}),
            jobs: queue.jobs,
          },
          null,
          2,
        ),
      );
  } finally {
    await queue.close();
  }
  return true;
}
