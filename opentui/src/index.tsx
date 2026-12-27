#!/usr/bin/env bun
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { runCli } from "./cli.js";
import { parseVideoUrl } from "./search.js";

const xdg = (key: string, fallback: string) => {
  const value = process.env[key] || join(homedir(), fallback);
  if (!isAbsolute(value)) throw new Error(`${key} must be absolute`);
  return join(value, "ytui");
};

async function main() {
  const args = process.argv.slice(2);
  let directory = xdg("XDG_DATA_HOME", ".local/share");
  let configPath = join(xdg("XDG_CONFIG_HOME", ".config"), "config.toml");
  for (const flag of ["--data-dir", "--config"]) {
    const i = args.indexOf(flag);
    if (i >= 0) {
      const value = args[i + 1];
      if (!value || !isAbsolute(value)) throw new Error(`${flag} needs an absolute path`);
      if (flag === "--data-dir") directory = value;
      else configPath = value;
      args.splice(i, 2);
    }
  }
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) {
    console.log(
      "ytui — OpenTUI intentional inbox\n\nRun: ytui [YouTube-video-URL] (interactive terminal required)\nKeys: r creator refresh, Shift-R all creators, / local filter, f YouTube search, o open URL, n next results, ? help, q quit.\nConfig: $XDG_CONFIG_HOME/ytui/config.toml or ~/.config/ytui/config.toml\nData: $XDG_DATA_HOME/ytui/library.json or ~/.local/share/ytui/library.json\nCLI: --import-takeout DIR [--history] previews; repeat with --apply TOKEN to commit.\n--index-metadata later|all|history|playlist:NAME [--limit 1..50] [--drain]\n--download ID [--audio] | --delete-download ID --apply ID\n--summarize ID | --ask ID --question TEXT (foreground)\n--enqueue-summary ID | --enqueue-transcript ID (detached)\n--notes-status | --notes-pause | --notes-resume | --notes-worker\n--export-library PATH | --export-feed https://your-server/media/\nOptional --data-dir ABSOLUTE_PATH / --config ABSOLUTE_PATH. Note CLI commands work while the TUI is open; other CLI actions need it closed.",
    );
    return;
  }
  if (args.length === 1 && ["--version", "-v"].includes(args[0]!)) {
    console.log("ytui 0.1.0 (OpenTUI)");
    return;
  }
  if (await runCli(args, directory, configPath)) return;
  if (args.length > 1) throw new Error("Use ytui [YouTube-video-URL]; see ytui --help");
  const initialUrl = args.length ? parseVideoUrl(args[0]!) : undefined;
  const { runTui } = await import("./tui.js");
  await runTui(directory, configPath, initialUrl);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
