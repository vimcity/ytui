export const publishedSources = [
  "approximate",
  "upload_timestamp",
  "upload_day",
  "release_timestamp",
] as const;
export type PublishedSource = (typeof publishedSources)[number];
export type PublishedDate = { published: number | null; published_source?: PublishedSource };

const timestamp = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  Number.isFinite(new Date(value * 1000).getTime())
    ? value
    : null;

const uploadDay = (value: unknown): number | null => {
  if (typeof value !== "string" || !/^\d{8}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  // setUTCFullYear avoids Date.UTC's special interpretation of years 00–99.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return timestamp(date.getTime() / 1000);
};

export const decodePublishedDate = (
  data: Record<string, unknown>,
  timestampSource: "approximate" | "upload_timestamp",
): PublishedDate => {
  const uploaded = timestamp(data.timestamp);
  if (uploaded !== null) return { published: uploaded, published_source: timestampSource };
  const released = timestamp(data.release_timestamp);
  if (released !== null) return { published: released, published_source: "release_timestamp" };
  const day = uploadDay(data.upload_date);
  return day === null ? { published: null } : { published: day, published_source: "upload_day" };
};

const quality = (source: PublishedSource | undefined) => {
  switch (source) {
    case "approximate":
      return 0;
    case undefined:
      return 1; // Legacy dates have unknown quality; do not replace them with guesses.
    case "upload_day":
      return 2;
    case "release_timestamp":
      return 3; // Precise event/schedule time, not necessarily the upload time.
    case "upload_timestamp":
      return 4;
  }
};

export const mergePublishedDate = (
  existing: PublishedDate,
  incoming: PublishedDate,
): PublishedDate => {
  const selected =
    incoming.published !== null &&
    (existing.published === null ||
      quality(incoming.published_source) >= quality(existing.published_source))
      ? incoming
      : existing;
  return {
    published: selected.published,
    ...(selected.published !== null && selected.published_source !== undefined
      ? { published_source: selected.published_source }
      : {}),
  };
};
