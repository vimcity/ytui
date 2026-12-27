import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { emptyLibrary, type Library } from "../src/model.js";
import { stopAllCommands, stopPlayer } from "../src/process.js";
const directories: string[] = [];
export const temporary = () => {
  const dir = mkdtempSync(join(tmpdir(), "ytui-review-"));
  directories.push(dir);
  return dir;
};
export const fixture = (): Library => ({
  ...emptyLibrary(),
  channels: [
    {
      id: "UC0000000000000000000001",
      name: "Alpha",
      url: "https://www.youtube.com/@alpha/videos",
      refreshed_at: 0,
    },
    {
      id: "UC0000000000000000000002",
      name: "Beta",
      url: "https://www.youtube.com/@beta/videos",
      refreshed_at: 0,
    },
  ],
  videos: Array.from({ length: 30 }, (_, i) => ({
    id: `demo${String(i).padStart(7, "0")}`,
    channel_id: "UC0000000000000000000001",
    channel: "Alpha",
    title: `Video ${String(i).padStart(2, "0")}`,
    duration: 100,
    published: 1700000000 - i * 86400,
    discovered_at: 100,
    later: false,
    watched: false,
    dismissed: false,
    description: "A description\n".repeat(60),
  })),
});
export const executable = (dir: string, source: string) => {
  const path = join(dir, `fake-tool-${Math.random()}`);
  writeFileSync(path, `#!${process.execPath}\n${source}\n`);
  chmodSync(path, 0o700);
  return path;
};
export const cleanup = async () => {
  await stopPlayer();
  await stopAllCommands();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
};
