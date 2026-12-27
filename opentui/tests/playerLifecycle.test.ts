import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchPlayer, runCommand, stopAllCommands, stopPlayer } from "../src/process.js";

const directories: string[] = [];
const pidfiles: string[] = [];
const launchers: ReturnType<typeof Bun.spawn>[] = [];
const temporary = () => {
  const dir = mkdtempSync(join(tmpdir(), "ytui-lifecycle-test-"));
  directories.push(dir);
  return dir;
};
const waitFor = async (ready: () => boolean) => {
  for (let i = 0; i < 200 && !ready(); i++) await Bun.sleep(10);
  expect(ready()).toBe(true);
};
const alive = (pid: number) => {
  const result = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]);
  const state = new TextDecoder().decode(result.stdout).trim();
  return state.length > 0 && !state.startsWith("Z");
};
const fakePlayer = (pidfile: string, body = "") => {
  pidfiles.push(pidfile);
  return [
    process.execPath,
    "-e",
    `import { writeFileSync, writeSync } from 'node:fs'; process.on('SIGTERM',()=>process.exit(0)); writeFileSync(${JSON.stringify(pidfile)},String(process.pid)); ${body}; setInterval(()=>{},1000)`,
  ];
};
const readPid = (path: string) => Number(readFileSync(path, "utf8"));

afterEach(async () => {
  await stopAllCommands();
  for (const path of pidfiles.splice(0)) {
    if (!existsSync(path)) continue;
    try {
      process.kill(-readPid(path), "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  for (const child of launchers.splice(0)) {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    await child.exited;
  }
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("preserved player survives actual launcher exit and can write stderr afterwards", async () => {
  const dir = temporary();
  const pidfile = join(dir, "pid");
  const gate = join(dir, "write-now");
  const marker = join(dir, "later-marker");
  const args = fakePlayer(
    pidfile,
    `while (!require('node:fs').existsSync(${JSON.stringify(gate)})) await Bun.sleep(10); writeSync(2, 'after launcher exit\\n'.repeat(10000)); await Bun.sleep(100); writeFileSync(${JSON.stringify(marker)},'stderr remained writable')`,
  );
  const modulePath = fileURLToPath(new URL("../src/process.ts", import.meta.url));
  const launcher = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import { launchPlayer, stopAllCommands } from ${JSON.stringify(modulePath)};
    import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
    launchPlayer(${JSON.stringify(args)},()=>writeFileSync(${JSON.stringify(join(dir, "callback"))},'unexpected'));
    while (!existsSync(${JSON.stringify(pidfile)})) await Bun.sleep(10);
    const directory = readdirSync(${JSON.stringify(dir)}).find(name=>name.startsWith('ytui-player-'));
    const path = ${JSON.stringify(dir)}+'/'+directory;
    writeFileSync(${JSON.stringify(join(dir, "permissions"))},JSON.stringify([statSync(path).mode & 0o777,statSync(path+'/stderr').mode & 0o777]));
    await stopAllCommands({preservePlayer:true});
    writeFileSync(${JSON.stringify(join(dir, "remaining"))},JSON.stringify(readdirSync(${JSON.stringify(dir)}).filter(name=>name.startsWith('ytui-player-'))));
  `,
    ],
    {
      cwd: dir,
      env: { ...process.env, TMPDIR: dir },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    },
  );
  launchers.push(launcher);
  await waitFor(() => launcher.exitCode !== null);
  expect(await launcher.exited).toBe(0);
  expect(await new Response(launcher.stderr).text()).toBe("");
  expect(JSON.parse(readFileSync(join(dir, "permissions"), "utf8"))).toEqual([0o700, 0o600]);
  expect(JSON.parse(readFileSync(join(dir, "remaining"), "utf8"))).toEqual([]);
  expect(alive(readPid(pidfile))).toBe(true);
  writeFileSync(gate, "go");
  await waitFor(() => existsSync(marker));
  expect(readFileSync(marker, "utf8")).toBe("stderr remained writable");
  expect(alive(readPid(pidfile))).toBe(true);
  expect(existsSync(join(dir, "callback"))).toBe(false);
}, 10000);

test("default cleanup stops the player and suppresses its UI callback", async () => {
  const pidfile = join(temporary(), "pid");
  const results: (string | null)[] = [];
  launchPlayer(fakePlayer(pidfile), (error) => results.push(error));
  await waitFor(() => existsSync(pidfile));
  await stopAllCommands();
  await waitFor(() => !alive(readPid(pidfile)));
  expect(results).toEqual([]);
});

test("singleton rejects another player and explicit stop allows a replacement", async () => {
  const dir = temporary();
  const first = join(dir, "first");
  const second = join(dir, "second");
  launchPlayer(fakePlayer(first), () => {});
  await waitFor(() => existsSync(first));
  expect(() => launchPlayer(fakePlayer(second), () => {})).toThrow("already running");
  await stopPlayer();
  expect(alive(readPid(first))).toBe(false);
  launchPlayer(fakePlayer(second), () => {});
  await waitFor(() => existsSync(second));
  await stopPlayer();
  expect(alive(readPid(second))).toBe(false);
});

test("preserving the player still kills ordinary commands and drops its exit callback", async () => {
  const dir = temporary();
  const playerPid = join(dir, "player");
  const commandPid = join(dir, "command");
  const results: (string | null)[] = [];
  const args = fakePlayer(
    playerPid,
    `while (!require('node:fs').existsSync(${JSON.stringify(join(dir, "exit"))})) await Bun.sleep(10); process.exit(0)`,
  );
  launchPlayer(args, (error) => results.push(error));
  const command = runCommand(fakePlayer(commandPid), { timeoutMs: 5000 }).then(
    () => null,
    (error: unknown) => error,
  );
  await waitFor(() => existsSync(playerPid) && existsSync(commandPid));
  await stopAllCommands({ preservePlayer: true });
  expect(await command).toBeInstanceOf(Error);
  expect(alive(readPid(commandPid))).toBe(false);
  expect(alive(readPid(playerPid))).toBe(true);
  await stopAllCommands();
  expect(alive(readPid(playerPid))).toBe(true);
  writeFileSync(join(dir, "exit"), "go");
  await waitFor(() => !alive(readPid(playerPid)));
  await Bun.sleep(20);
  expect(results).toEqual([]);
});

test("normal exits and failures report once with only a bounded stderr tail", async () => {
  const success = await new Promise<string | null>((resolve) =>
    launchPlayer([process.execPath, "-e", "process.exit(0)"], resolve),
  );
  expect(success).toBeNull();
  const error = await new Promise<string | null>((resolve) =>
    launchPlayer(
      [
        process.execPath,
        "-e",
        "require('node:fs').writeSync(2,'prefix-to-discard'+'x'.repeat(17*1024*1024)+'tail-marker'); process.exit(7)",
      ],
      resolve,
    ),
  );
  expect(error).toStartWith("mpv exited with 7: ");
  expect(error).toEndWith("tail-marker");
  expect(error).not.toContain("prefix-to-discard");
  expect(error!.length).toBeLessThanOrEqual("mpv exited with 7: ".length + 1600);
});

test("spawn failures release private stderr storage and allow another launch", async () => {
  const before = readdirSync(tmpdir())
    .filter((name) => name.startsWith("ytui-player-"))
    .sort();
  expect(() => launchPlayer([join(temporary(), "missing-player")], () => {})).toThrow();
  expect(
    readdirSync(tmpdir())
      .filter((name) => name.startsWith("ytui-player-"))
      .sort(),
  ).toEqual(before);
  expect(
    await new Promise<string | null>((resolve) =>
      launchPlayer([process.execPath, "-e", "process.exit(0)"], resolve),
    ),
  ).toBeNull();
  expect(
    readdirSync(tmpdir())
      .filter((name) => name.startsWith("ytui-player-"))
      .sort(),
  ).toEqual(before);
});
