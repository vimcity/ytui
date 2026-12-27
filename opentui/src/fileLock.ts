import { dlopen, FFIType } from "bun:ffi";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

/** Independent nonblocking flock; never unlink a lock file while another process may use it. */
export function tryFileLock(path: string): { close(): void } | undefined {
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error("Note queue locking is supported on macOS/Linux only");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const native = dlopen(
    process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } },
  );
  let fd: number;
  try {
    fd = openSync(path, "a+", 0o600);
  } catch (error) {
    native.close();
    throw error;
  }
  if (native.symbols.flock(fd, 2 | 4) !== 0) {
    closeSync(fd);
    native.close();
    return undefined;
  }
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      closeSync(fd);
      native.close();
    },
  };
}
