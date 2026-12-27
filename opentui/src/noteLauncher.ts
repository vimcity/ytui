import { join } from "node:path";

export function startNoteWorker(directory: string, configPath: string): number {
  const command = import.meta.path.startsWith("/$bunfs/")
    ? [process.execPath]
    : [process.execPath, join(import.meta.dir, "index.tsx")];
  const child = Bun.spawn(
    [...command, "--data-dir", directory, "--config", configPath, "--notes-worker"],
    {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    },
  );
  child.unref();
  return child.pid;
}
