import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const children = new Set<ReturnType<typeof Bun.spawn>>();
const OUTPUT_LIMIT = 16 * 1024 * 1024;
const killTree = (
  child: ReturnType<typeof Bun.spawn>,
  signal: "SIGTERM" | "SIGKILL" = "SIGKILL",
) => {
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(signal);
  }
};

async function readBounded(
  stream: ReadableStream<Uint8Array>,
  kill: () => void,
  limit: number,
  onOutput?: (chunk: string) => void,
): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        kill();
        const budget = limit >= 1024 * 1024 ? `${limit / (1024 * 1024)} MiB` : `${limit} bytes`;
        throw new Error(
          `Command output exceeded the ${budget} safety limit; response rejected, previous successful updates kept.`,
        );
      }
      onOutput?.(new TextDecoder().decode(value));
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  } finally {
    reader.releaseLock();
  }
}

export const stopAllCommands = async (options: { preservePlayer?: boolean } = {}) => {
  if (options.preservePlayer) detachPlayer();
  else await stopPlayer();
  const active = [...children];
  for (const child of active) killTree(child);
  await Promise.all(active.map((child) => child.exited));
};

export const runCommand = async (
  args: string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    outputLimit?: number;
    onOutput?: (chunk: string) => void;
  },
): Promise<string> => {
  options.signal?.throwIfAborted();
  const child = Bun.spawn(args, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  children.add(child);
  const kill = () => {
    killTree(child);
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  try {
    const [stdout, stderr, code] = await Promise.all([
      readBounded(child.stdout, kill, options.outputLimit ?? OUTPUT_LIMIT, options.onOutput),
      readBounded(child.stderr, kill, options.outputLimit ?? OUTPUT_LIMIT, options.onOutput),
      child.exited,
    ]);
    options.signal?.throwIfAborted();
    if (timedOut) throw new Error(`Command timed out: ${args[0]}`);
    if (code !== 0)
      throw new Error(`${args[0]} exited with ${code}: ${stderr.trim().slice(-1600)}`);
    return stdout;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    kill();
    await child.exited;
    children.delete(child);
  }
};

type Player = {
  child: ReturnType<typeof Bun.spawn>;
  stderrFd: number | null;
  directory: string;
  onExit: ((error: string | null) => void) | null;
};
let player: Player | null = null;

const releasePlayer = (active: Player) => {
  if (active.stderrFd === null) return;
  closeSync(active.stderrFd);
  active.stderrFd = null;
  rmSync(active.directory, { recursive: true, force: true });
};

const detachPlayer = () => {
  if (!player) return;
  const active = player;
  player = null;
  active.onExit = null;
  children.delete(active.child);
  active.child.unref();
  // The child's inherited file descriptor remains writable after unlinking.
  releasePlayer(active);
};

export const stopPlayer = async () => {
  if (!player) return;
  const active = player;
  player = null;
  active.onExit = null;
  const { child } = active;
  killTree(child, "SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    child.exited,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 1500);
    }),
  ]);
  if (timer) clearTimeout(timer);
  killTree(child);
  await child.exited;
  releasePlayer(active);
};

export const launchPlayer = (args: string[], onExit: (error: string | null) => void) => {
  if (player) throw new Error("A player is already running. Press x to stop it first.");
  const directory = mkdtempSync(join(tmpdir(), "ytui-player-"));
  let stderrFd: number | undefined;
  let active: Player;
  try {
    stderrFd = openSync(join(directory, "stderr"), "wx+", 0o600);
    const child = Bun.spawn(args, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: stderrFd,
      detached: true,
    });
    active = { child, stderrFd, directory, onExit };
  } catch (error) {
    if (stderrFd !== undefined) closeSync(stderrFd);
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const { child } = active;
  player = active;
  children.add(child);
  const finish = (error: string | null) => {
    const callback = player === active ? active.onExit : null;
    if (player === active) player = null;
    active.onExit = null;
    children.delete(child);
    releasePlayer(active);
    callback?.(error);
  };
  void child.exited
    .then((code) => {
      let error: string | null = null;
      if (code !== 0 && active.stderrFd !== null) {
        try {
          const size = fstatSync(active.stderrFd).size;
          const tail = Buffer.alloc(Math.min(size, 1600));
          const length = readSync(
            active.stderrFd,
            tail,
            0,
            tail.length,
            Math.max(0, size - tail.length),
          );
          error = `mpv exited with ${code}: ${tail.toString("utf8", 0, length)}`;
        } catch (cause) {
          error = String(cause);
        }
      }
      finish(error);
    })
    .catch((error: unknown) => finish(String(error)));
};
