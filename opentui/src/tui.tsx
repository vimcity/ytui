import {
  createCliRenderer,
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
} from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./App.js";
import { loadRuntimeConfig } from "./config.js";
import { LibraryStore } from "./storage.js";
import { stopAllCommands } from "./process.js";
import { configureTheme } from "./theme.js";
import { startNoteWorker } from "./noteLauncher.js";

export async function runTui(directory: string, configPath: string, initialUrl?: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("ytui needs an interactive terminal");
  const config = loadRuntimeConfig(configPath);
  configureTheme(config.theme, config.colors);
  const store = new LibraryStore(directory);
  let quitting: Promise<void> | null = null;
  let closeNoteJobs = async () => {};
  let editorActive = false;
  let closeEditor = async () => {};
  try {
    const renderer = await createCliRenderer({
      exitOnCtrlC: false,
      screenMode: "alternate-screen",
      externalOutputMode: "passthrough",
      onDestroy: () => {
        void quit();
      },
    });
    const quit = (): Promise<void> => {
      quitting ??= (async () => {
        const failures = (await Promise.allSettled([closeNoteJobs(), closeEditor()])).filter(
          (result) => result.status === "rejected",
        );
        try {
          await stopAllCommands({ preservePlayer: true });
        } catch (error) {
          failures.push({ status: "rejected", reason: error });
        } finally {
          store.close();
          renderer.destroy();
          for (const failure of failures)
            console.error(
              `Shutdown cleanup warning: ${String(failure.reason)}. The previous durable queue is preserved; unfinished jobs require explicit resume.`,
            );
          process.exit(failures.length ? 1 : 0);
        }
      })();
      return quitting;
    };
    process.once("SIGINT", () => {
      void quit();
    });
    process.once("SIGTERM", () => {
      void quit();
    });
    createRoot(renderer).render(
      <App
        initialUrl={initialUrl}
        store={store}
        config={config}
        directory={directory}
        noteConfigPath={configPath}
        onStartNoteWorker={() => {
          startNoteWorker(directory, configPath);
        }}
        onQuit={quit}
        onCopyUrl={async (url, signal) => {
          const clipboard = createClipboard({
            host: createHostClipboard({ timeoutMs: 3000, maxWriteBytes: 4096 }),
            terminal: createRendererClipboardAdapter(renderer),
          });
          try {
            const result = await clipboard.writeText(url, {
              destination: "best-available",
              signal,
            });
            if (result.host.status === "written") return "Video URL copied.";
            if (result.terminal.status === "attempted")
              return "Video URL sent to terminal clipboard.";
            throw new Error("Clipboard unavailable or denied by the terminal.");
          } finally {
            await clipboard.dispose();
          }
        }}
        onRegisterShutdown={(close) => {
          closeNoteJobs = close;
        }}
        onOpenNote={async (path) => {
          if (editorActive || quitting) return;
          editorActive = true;
          renderer.suspend();
          try {
            const child = Bun.spawn(["nvim", "--cmd", "set nomodeline noexrc", "--", path], {
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
            });
            closeEditor = async () => {
              child.kill("SIGTERM");
              const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
              try {
                await child.exited;
              } finally {
                clearTimeout(timer);
              }
            };
            const code = await child.exited;
            if (code !== 0)
              throw new Error(`Neovim exited with ${code}; note remains saved at ${path}`);
          } finally {
            closeEditor = async () => {};
            editorActive = false;
            if (!quitting) renderer.resume();
          }
        }}
      />,
    );
  } catch (error) {
    store.close();
    throw error;
  }
}
