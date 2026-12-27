import { dlopen, FFIType } from "bun:ffi";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { emptyLibrary, type Library, validateLibrary } from "./model.js";

export const atomicWrite = (path: string, content: string | Uint8Array) => {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomUUID()}`;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, path);
    const directory = openSync(dirname(path), "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temporary)) unlinkSync(temporary);
  }
};

export class LibraryStore {
  private fd: number;
  private native: ReturnType<
    typeof dlopen<{
      flock: { args: [typeof FFIType.i32, typeof FFIType.i32]; returns: typeof FFIType.i32 };
    }>
  >;
  private closed = false;
  current: Library;
  readonly path: string;

  constructor(directory: string) {
    if (!["darwin", "linux"].includes(process.platform))
      throw new Error("Library locking is supported on macOS/Linux only");
    mkdirSync(directory, { recursive: true });
    this.path = join(directory, "library.json");
    this.native = dlopen(
      process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
      { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } },
    );
    this.fd = openSync(join(directory, "library.lock"), "a+", 0o600);
    if (this.native.symbols.flock(this.fd, 2 | 4) !== 0) {
      closeSync(this.fd);
      this.native.close();
      throw new Error("Another ytui (OpenTUI or Rust) is using this library. Close it first.");
    }
    try {
      this.current = existsSync(this.path)
        ? (JSON.parse(readFileSync(this.path, "utf8")) as Library)
        : emptyLibrary();
      validateLibrary(this.current);
      // Earlier OpenTUI builds omitted this required Rust field; zero records unknown discovery time.
      this.current = {
        ...this.current,
        videos: this.current.videos.map((video) => ({
          ...video,
          discovered_at: video.discovered_at ?? 0,
        })),
      };
    } catch (error) {
      this.close();
      throw error;
    }
  }

  update(transform: (library: Library) => Library): Library {
    if (this.closed) throw new Error("Library is closed");
    const next = transform(structuredClone(this.current));
    validateLibrary(next);
    atomicWrite(this.path, `${JSON.stringify(next, null, 2)}\n`);
    this.current = next;
    return next;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.fd);
    this.native.close();
  }
}
