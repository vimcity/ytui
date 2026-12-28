import { open } from "node:fs/promises";
import { imageInfo, NativeImage, type RawImage } from "@opentui/core";

export const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;

export function hasStandardYoutubePadding(path: string, raw: RawImage): boolean {
  if (!/(?:-url|-dearrow-fallback)\.img$/.test(path) || raw.width !== 480 || raw.height !== 360)
    return false;

  // hqdefault has fixed 45px bands. Ignore two JPEG-bleed rows at each boundary;
  // never scan inward or trim arbitrary black artwork (including true DeArrow).
  for (let y = 0; y < 360; y++) {
    if (y > 42 && y < 317) continue;
    let dark = 0;
    let total = 0;
    for (let x = 0; x < 480; x++) {
      const offset = y * raw.stride + x * 4;
      if (raw.data[offset + 3] !== 255) return false;
      const value = Math.max(raw.data[offset]!, raw.data[offset + 1]!, raw.data[offset + 2]!);
      if (value <= 20) dark++;
      total += value;
    }
    if (dark < 480 * 0.98 || total > 480 * 8) return false;
  }

  // A black frame, a few bright specks, or a thin stripe is ambiguous. The first
  // content row may itself be black, so evidence comes from the whole interior.
  let bright = 0;
  let contentRows = 0;
  for (let y = 45; y < 315; y++) {
    let rowBright = 0;
    for (let x = 0; x < 480; x++) {
      const offset = y * raw.stride + x * 4;
      if (raw.data[offset + 3] !== 255) return false;
      if (Math.max(raw.data[offset]!, raw.data[offset + 1]!, raw.data[offset + 2]!) > 32)
        rowBright++;
    }
    bright += rowBright;
    if (rowBright >= 480 * 0.05) contentRows++;
  }
  return bright >= 480 * 270 * 0.1 && contentRows >= 90;
}

export async function loadCachedThumbnail(path: string, signal: AbortSignal): Promise<NativeImage> {
  signal.throwIfAborted();
  const file = await open(path, "r");
  let bytes: Uint8Array;
  try {
    signal.throwIfAborted();
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Thumbnail cache is not a regular file");
    if (stat.size > MAX_THUMBNAIL_BYTES) throw new Error("Thumbnail exceeds 8 MiB");
    bytes = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Thumbnail cache changed while reading");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== stat.size)
      throw new Error("Thumbnail cache changed while reading");
  } finally {
    await file.close();
  }
  signal.throwIfAborted();
  const info = imageInfo(bytes);
  const image = NativeImage.decode(bytes);
  try {
    if (
      info.width === 480 &&
      info.height === 360 &&
      /(?:-url|-dearrow-fallback)\.img$/.test(path) &&
      hasStandardYoutubePadding(path, image.raw())
    ) {
      const cropped = image.extract({ left: 0, top: 45, width: 480, height: 270 });
      image.dispose();
      return cropped;
    }
    return image;
  } catch (error) {
    image.dispose();
    throw error;
  }
}
