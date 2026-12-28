import { afterEach, expect, spyOn, test } from "bun:test";
import { ImageRenderable, NativeImage, type RawImage } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { CachedThumbnail } from "../src/CachedThumbnail.js";
import { SearchRow } from "../src/SearchRow.js";
import { loadRuntimeConfig } from "../src/config.js";
import * as presentation from "../src/thumbnailPresentation.js";
import { cleanup, fixture, temporary } from "./fixtures.js";

const { hasStandardYoutubePadding, loadCachedThumbnail, MAX_THUMBNAIL_BYTES } = presentation;
afterEach(cleanup);

function pixels(width = 480, height = 360, padded = true): RawImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const content = !padded || (y >= 45 && y < height - 45);
      data.set(content ? [60 + (x % 180), 40 + (y % 160), 90, 255] : [0, 0, 0, 255], offset);
    }
  }
  return {
    data,
    width,
    height,
    stride: width * 4,
    format: "rgba8",
    colorSpace: "srgb",
    alpha: "straight",
  };
}

function paintRow(raw: RawImage, row: number, color: number) {
  for (let x = 0; x < raw.width; x++)
    raw.data.set([color, color, color, 255], row * raw.stride + x * 4);
}

// A tiny fixture-only PNG encoder: production uses only the native image API.
function png(raw: RawImage): Buffer {
  const chunk = (name: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(raw.width, 0);
  header.writeUInt32BE(raw.height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc((raw.width * 4 + 1) * raw.height);
  for (let y = 0; y < raw.height; y++)
    scanlines.set(
      raw.data.subarray(y * raw.stride, y * raw.stride + raw.width * 4),
      y * (raw.width * 4 + 1) + 1,
    );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines)),
    chunk("IEND", new Uint8Array()),
  ]);
}

const signal = () => new AbortController().signal;
type PendingThumbnail = {
  path: string;
  signal: AbortSignal;
  resolve: (image: NativeImage) => void;
  reject: (error: Error) => void;
};

test("standard padding decision tolerates JPEG boundary bleed and dark content boundaries", () => {
  const raw = pixels();
  for (const row of [43, 44, 315, 316]) paintRow(raw, row, 55);
  for (const row of [45, 46, 313, 314]) paintRow(raw, row, 0);
  // Sparse outer-band compression noise is acceptable, not a broad bright border.
  raw.data.set([80, 80, 80, 255], 10 * raw.stride);
  expect(hasStandardYoutubePadding("/cache/id-url.img", raw)).toBe(true);
  expect(hasStandardYoutubePadding("/cache/id-dearrow-fallback.img", raw)).toBe(true);
  paintRow(raw, 42, 25);
  expect(hasStandardYoutubePadding("/cache/id-url.img", raw)).toBe(false);
});

test("padding decision preserves full-frame, ambiguous, nonstandard and true DeArrow artwork", () => {
  expect(hasStandardYoutubePadding("id-dearrow.img", pixels())).toBe(false);
  expect(hasStandardYoutubePadding("id.img", pixels())).toBe(false);
  expect(hasStandardYoutubePadding("id-url.img.extra", pixels())).toBe(false);
  expect(hasStandardYoutubePadding("id-url.img", pixels(480, 360, false))).toBe(false);
  for (const [width, height] of [
    [480, 270],
    [360, 360],
    [270, 480],
    [640, 480],
  ])
    expect(hasStandardYoutubePadding("id-url.img", pixels(width, height))).toBe(false);
  const ambiguous = pixels();
  for (let row = 45; row < 315; row++) paintRow(ambiguous, row, 0);
  expect(hasStandardYoutubePadding("id-url.img", ambiguous)).toBe(false);
  paintRow(ambiguous, 180, 255);
  expect(hasStandardYoutubePadding("id-url.img", ambiguous)).toBe(false);
  ambiguous.data[3] = 0;
  expect(hasStandardYoutubePadding("id-url.img", ambiguous)).toBe(false);
});

test("old raw cache crops exactly the center 480x270 without rewriting or extra cinematic trimming", async () => {
  const directory = temporary();
  const path = join(directory, "old-url.img");
  const raw = pixels();
  for (let row = 45; row < 55; row++) paintRow(raw, row, 0);
  for (let row = 305; row < 315; row++) paintRow(raw, row, 0);
  const original = png(raw);
  writeFileSync(path, original);
  const image = await loadCachedThumbnail(path, signal());
  try {
    expect([image.width, image.height]).toEqual([480, 270]);
    expect(image.raw().data).toEqual(raw.data.slice(45 * raw.stride, 315 * raw.stride));
    expect(new Uint8Array(readFileSync(path))).toEqual(new Uint8Array(original));
  } finally {
    image.dispose();
  }
});

test("cache loader preserves dimensions and exact pixels for non-padding sources", async () => {
  const directory = temporary();
  for (const [name, raw] of [
    ["true-dearrow.img", pixels()],
    ["full-url.img", pixels(480, 360, false)],
    ["wide-url.img", pixels(480, 270, false)],
    ["square-url.img", pixels(180, 180, false)],
    ["portrait-url.img", pixels(120, 240, false)],
  ] as const) {
    const path = join(directory, name);
    writeFileSync(path, png(raw));
    const image = await loadCachedThumbnail(path, signal());
    try {
      expect([image.width, image.height]).toEqual([raw.width, raw.height]);
      expect(image.raw().data).toEqual(raw.data);
    } finally {
      image.dispose();
    }
  }
  const fallback = join(directory, "public-dearrow-fallback.img");
  writeFileSync(fallback, png(pixels()));
  const image = await loadCachedThumbnail(fallback, signal());
  expect([image.width, image.height]).toEqual([480, 270]);
  image.dispose();
});

test("cache loader rejects corrupt, truncated, oversized and aborted reads before native decode", async () => {
  const directory = temporary();
  const decode = spyOn(NativeImage, "decode");
  try {
    for (const bytes of [
      Buffer.from("not an image"),
      png(pixels()).subarray(0, 20),
      Buffer.alloc(0),
    ]) {
      const path = join(directory, "broken-url.img");
      writeFileSync(path, bytes);
      await expect(loadCachedThumbnail(path, signal())).rejects.toThrow();
    }
    const path = join(directory, "large-url.img");
    writeFileSync(path, "");
    truncateSync(path, MAX_THUMBNAIL_BYTES + 1);
    await expect(loadCachedThumbnail(path, signal())).rejects.toThrow("exceeds 8 MiB");
    const controller = new AbortController();
    controller.abort();
    await expect(loadCachedThumbnail(path, controller.signal)).rejects.toThrow();
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

test("presenter aborts stale paths/retries/help loads and disposes every owned native handle", async () => {
  const directory = temporary();
  mkdirSync(join(directory, "thumbnails"));
  const video = fixture().videos[0]!;
  for (const mode of ["url", "dearrow"])
    writeFileSync(join(directory, "thumbnails", `${video.id}-${mode}.img`), "fixture");
  const config = {
    ...loadRuntimeConfig(join(directory, "none")),
    thumbnailMode: "url" as const,
    imageProtocol: "blocks" as const,
  };
  const pending: PendingThumbnail[] = [];
  const load = spyOn(presentation, "loadCachedThumbnail").mockImplementation(
    (path, signal) =>
      new Promise<NativeImage>((resolve, reject) =>
        pending.push({ path, signal, resolve, reject }),
      ),
  );
  const render = (showThumbnail: boolean, version = 0, mode: "url" | "dearrow" = "url") => (
    <SearchRow
      video={video}
      active
      config={{ ...config, thumbnailMode: mode }}
      showThumbnail={showThumbnail}
      directory={directory}
      version={version}
    />
  );
  let updateProps!: (props: { show: boolean; version: number; mode: "url" | "dearrow" }) => void;
  function Harness() {
    const [props, setProps] = useState({
      show: false,
      version: 0,
      mode: "url" as "url" | "dearrow",
    });
    updateProps = setProps;
    return render(props.show, props.version, props.mode);
  }
  const ui = await testRender(<Harness />, { width: 80, height: 10 });
  const update = async (show: boolean, version = 0, mode: "url" | "dearrow" = "url") => {
    await act(async () => {
      updateProps({ show, version, mode });
      await ui.flush();
    });
  };
  const stale = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const current = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const abandoned = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const staleDispose = spyOn(stale, "dispose");
  const currentDispose = spyOn(current, "dispose");
  const abandonedDispose = spyOn(abandoned, "dispose");
  try {
    expect(load).not.toHaveBeenCalled();
    await update(true);
    expect(pending).toHaveLength(1);
    await update(true, 0, "dearrow");
    expect(pending[0]!.signal.aborted).toBe(true);
    expect(pending[1]!.path).toEndWith("-dearrow.img");
    await act(async () => {
      pending[0]!.resolve(stale);
      pending[1]!.resolve(current);
      await ui.flush();
    });
    expect(staleDispose).toHaveBeenCalledTimes(1);
    const image = ui.renderer.root.findDescendantById(
      `result-image-${video.id}`,
    ) as ImageRenderable;
    expect(image.image?.width).toBe(16);
    expect(image.fit).toBe("fit");
    await update(true, 1, "dearrow");
    expect(currentDispose).toHaveBeenCalledTimes(1);
    expect(ui.renderer.root.findDescendantById(`result-image-${video.id}`)).toBeUndefined();
    expect(pending).toHaveLength(3);
    await update(false, 1, "dearrow");
    expect(pending[2]!.signal.aborted).toBe(true);
    await act(async () => {
      pending[2]!.resolve(abandoned);
      await ui.flush();
    });
    expect(abandonedDispose).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(3);
    expect(ui.captureCharFrame()).not.toContain("Image unavailable");
    await update(true, 1, "dearrow");
    expect(pending).toHaveLength(4);
    await update(false, 1, "dearrow");
    await act(async () => {
      pending[3]!.reject(new Error("stale failure"));
      await ui.flush();
    });
    expect(ui.captureCharFrame()).not.toContain("Image unavailable");
    await update(true, 1, "dearrow");
    const restored = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
    const restoredDispose = spyOn(restored, "dispose");
    await act(async () => {
      pending[4]!.resolve(restored);
      await ui.flush();
    });
    expect(ui.renderer.root.findDescendantById(`result-image-${video.id}`)).toBeDefined();
    await update(false, 1, "dearrow");
    expect(restoredDispose).toHaveBeenCalledTimes(1);
    expect(ui.renderer.root.findDescendantById(`result-image-${video.id}`)).toBeUndefined();
    expect(pending).toHaveLength(5);
    restoredDispose.mockRestore();
  } finally {
    act(() => ui.renderer.destroy());
    load.mockRestore();
    staleDispose.mockRestore();
    currentDispose.mockRestore();
    abandonedDispose.mockRestore();
  }
});

test("presenter reports current cache errors and retries an overwritten same path/version key", async () => {
  const directory = temporary();
  const path = join(directory, "retry-url.img");
  writeFileSync(path, "bad cache");
  const errors: unknown[] = [];
  const render = (version: number) => (
    <CachedThumbnail
      id="retry-image"
      path={path}
      version={version}
      protocol="blocks"
      width={16}
      height={4}
      onError={(error) => errors.push(error)}
    />
  );
  let retry!: (version: number) => void;
  function Harness() {
    const [version, setVersion] = useState(0);
    retry = setVersion;
    return render(version);
  }
  const ui = await testRender(<Harness />, { width: 40, height: 8 });
  const flush = async () => {
    await act(async () => {
      await Bun.sleep(10);
      await ui.flush();
    });
  };
  try {
    for (let i = 0; i < 30 && !errors.length; i++) await flush();
    expect(errors).toHaveLength(1);
    writeFileSync(path, png(pixels()));
    await act(async () => {
      retry(1);
      await ui.flush();
    });
    for (let i = 0; i < 30 && !ui.renderer.root.findDescendantById("retry-image"); i++)
      await flush();
    const image = ui.renderer.root.findDescendantById("retry-image") as ImageRenderable;
    expect([image.image?.width, image.image?.height]).toEqual([480, 270]);
    expect(errors).toHaveLength(1);
  } finally {
    act(() => ui.renderer.destroy());
  }
});

test("returning to a disposed source while its replacement is pending never reuses the old handle", async () => {
  const pending: PendingThumbnail[] = [];
  const load = spyOn(presentation, "loadCachedThumbnail").mockImplementation(
    (path, signal) =>
      new Promise<NativeImage>((resolve, reject) =>
        pending.push({ path, signal, resolve, reject }),
      ),
  );
  const errors: unknown[] = [];
  let select!: (path: string) => void;
  function Harness() {
    const [path, setPath] = useState("a-url.img");
    select = setPath;
    return (
      <CachedThumbnail
        id="switching-image"
        path={path}
        version={0}
        protocol="blocks"
        width={16}
        height={4}
        onError={(error) => errors.push(error)}
      />
    );
  }
  const ui = await testRender(<Harness />, { width: 40, height: 8 });
  const first = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const disposeFirst = spyOn(first, "dispose");
  const replacement = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const disposeReplacement = spyOn(replacement, "dispose");
  const restored = NativeImage.fromRgba(pixels(16, 9, false).data, 16, 9);
  const disposeRestored = spyOn(restored, "dispose");
  try {
    await act(async () => {
      pending[0]!.resolve(first);
      await ui.flush();
    });
    expect(
      (ui.renderer.root.findDescendantById("switching-image") as ImageRenderable).image?.width,
    ).toBe(16);
    await act(async () => {
      select("b-url.img");
      await ui.flush();
    });
    expect(disposeFirst).toHaveBeenCalledTimes(1);
    expect(ui.renderer.root.findDescendantById("switching-image")).toBeUndefined();
    await act(async () => {
      select("a-url.img");
      await ui.flush();
    });
    expect(pending).toHaveLength(3);
    expect(pending[1]!.signal.aborted).toBe(true);
    expect(ui.renderer.root.findDescendantById("switching-image")).toBeUndefined();
    expect(errors).toEqual([]);
    await act(async () => {
      pending[1]!.resolve(replacement);
      await ui.flush();
    });
    expect(disposeReplacement).toHaveBeenCalledTimes(1);
    expect(ui.renderer.root.findDescendantById("switching-image")).toBeUndefined();
    await act(async () => {
      pending[2]!.resolve(restored);
      await ui.flush();
    });
    expect(
      (ui.renderer.root.findDescendantById("switching-image") as ImageRenderable).image?.width,
    ).toBe(16);
    expect(errors).toEqual([]);
    act(() => ui.renderer.destroy());
    expect(disposeRestored).toHaveBeenCalledTimes(1);
  } finally {
    if (!ui.renderer.isDestroyed) act(() => ui.renderer.destroy());
    load.mockRestore();
    disposeFirst.mockRestore();
    disposeReplacement.mockRestore();
    disposeRestored.mockRestore();
  }
});
