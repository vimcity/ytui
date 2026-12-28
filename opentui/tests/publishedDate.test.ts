import { expect, test } from "bun:test";
import { decodePublishedDate, mergePublishedDate } from "../src/publishedDate.js";
import { validateLibrary } from "../src/model.js";
import { mergeRefresh, mergeVideoDetails } from "../src/services.js";
import { fixture } from "./fixtures.js";

test("provider timestamps are positive safe integers, with timestamp/release/day precedence", () => {
  expect(
    decodePublishedDate(
      { timestamp: 123, release_timestamp: 456, upload_date: "20240229" },
      "approximate",
    ),
  ).toEqual({ published: 123, published_source: "approximate" });
  expect(decodePublishedDate({ timestamp: 8_640_000_000_000 }, "upload_timestamp")).toEqual({
    published: 8_640_000_000_000,
    published_source: "upload_timestamp",
  });
  for (const timestamp of [
    undefined,
    null,
    "123",
    0,
    -1,
    1.2,
    NaN,
    Infinity,
    2 ** 53,
    Number.MAX_SAFE_INTEGER,
    8_640_000_000_001,
  ]) {
    expect(decodePublishedDate({ timestamp }, "approximate")).toEqual({ published: null });
    expect(
      decodePublishedDate(
        { timestamp, release_timestamp: 456, upload_date: "20240229" },
        "approximate",
      ),
    ).toEqual({ published: 456, published_source: "release_timestamp" });
    expect(
      decodePublishedDate(
        { timestamp, release_timestamp: timestamp, upload_date: "20240229" },
        "upload_timestamp",
      ),
    ).toEqual({ published: 1709164800, published_source: "upload_day" });
  }
});

test("upload days require strict real calendar dates and remain UTC midnight", () => {
  for (const [upload_date, published] of [
    ["19700102", 86400],
    ["20000229", 951782400],
    ["20240229", 1709164800],
    ["99991231", 253402214400],
  ] as const) {
    expect(decodePublishedDate({ upload_date }, "approximate")).toEqual({
      published,
      published_source: "upload_day",
    });
  }
  for (const upload_date of [
    undefined,
    null,
    20240229,
    "2024-02-29",
    " 20240229",
    "20240229\n",
    "202402290",
    "20230229",
    "19000229",
    "21000229",
    "20240431",
    "20240001",
    "20241301",
    "20240100",
    "20240132",
    "00000101",
    "00990101",
    "19691231",
    "19700101",
  ]) {
    expect(decodePublishedDate({ upload_date }, "approximate")).toEqual({ published: null });
  }
});

test("provider upload dates do not depend on the process timezone", () => {
  for (const TZ of ["UTC", "America/Los_Angeles", "Pacific/Kiritimati"]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--eval",
        `import { decodePublishedDate } from ${JSON.stringify(import.meta.resolve("../src/publishedDate.ts"))}; console.log(JSON.stringify(decodePublishedDate({upload_date:"20240229"}, "approximate")))`,
      ],
      { env: { ...process.env, TZ } },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      published: 1709164800,
      published_source: "upload_day",
    });
  }
});

test("date and source merge together without downgrading detailed or legacy dates", () => {
  const exact = { published: 100, published_source: "upload_timestamp" as const };
  const day = { published: 200, published_source: "upload_day" as const };
  const release = { published: 300, published_source: "release_timestamp" as const };
  const approximate = { published: 400, published_source: "approximate" as const };
  const legacy = { published: 500 };
  for (const existing of [exact, day, release, legacy]) {
    expect(mergePublishedDate(existing, approximate)).toEqual(existing);
    expect(mergePublishedDate(existing, { published: null })).toEqual(existing);
  }
  expect(mergePublishedDate(exact, day)).toEqual(exact);
  expect(mergePublishedDate(day, release)).toEqual(release);
  expect(mergePublishedDate(release, day)).toEqual(release);
  expect(mergePublishedDate(release, exact)).toEqual(exact);
  expect(mergePublishedDate(day, exact)).toEqual(exact);
  expect(mergePublishedDate(legacy, day)).toEqual(day);
  expect(mergePublishedDate(legacy, release)).toEqual(release);
  expect(
    mergePublishedDate(approximate, { published: 600, published_source: "approximate" }),
  ).toEqual({ published: 600, published_source: "approximate" });
  expect(mergePublishedDate({ published: null }, approximate)).toEqual(approximate);
  expect(mergePublishedDate({ published: null }, { published: null })).toEqual({ published: null });
});

test("refresh and delayed details preserve all current user state and unknown fields", () => {
  const library = fixture();
  const original = library.videos[0]!;
  const stale = {
    ...original,
    published: 900,
    published_source: "approximate" as const,
    details_fetched_at: 800,
    extra: "stale",
    liked: false,
    history_events: [],
  };
  const current = {
    ...original,
    published: 100,
    published_source: "upload_day" as const,
    watched: true,
    later: true,
    dismissed: true,
    liked: true,
    history_events: ["2024-01-01T00:00:00Z"],
    import_sources: ["takeout"],
    decision: "read" as const,
    note: "Keep this",
    extra: "current",
  };
  library.videos[0] = current;
  library.playlists["Keep"] = [current.id];
  for (const merged of [
    mergeVideoDetails(library, stale),
    mergeRefresh(library, { channel: library.channels[0]!, videos: [stale] }),
  ]) {
    expect(merged.videos[0]).toMatchObject(current);
    expect(merged.playlists).toEqual(library.playlists);
  }
  // A fetch time is a cache marker, not evidence about the date's precision.
  library.videos[0] = { ...original, published: 100, details_fetched_at: 999 };
  expect(
    mergeVideoDetails(library, { ...stale, published: 200, published_source: "upload_day" })
      .videos[0],
  ).toMatchObject({ published: 200, published_source: "upload_day" });
  library.videos[0] = {
    ...original,
    published: 100,
    published_source: "approximate",
    details_fetched_at: 999,
  };
  expect(mergeVideoDetails(library, stale).videos[0]).toMatchObject({
    published: 900,
    published_source: "approximate",
  });
});

test("schema accepts legacy absence and supported provenance, rejecting invalid sources", () => {
  const library = fixture();
  expect(() => validateLibrary(library)).not.toThrow();
  for (const published_source of [
    "approximate",
    "upload_timestamp",
    "upload_day",
    "release_timestamp",
  ]) {
    const value = structuredClone(library);
    Object.assign(value.videos[0]!, { published: 100, published_source });
    expect(() => validateLibrary(value)).not.toThrow();
  }
  for (const published_source of [null, "guessed", "", 3, {}]) {
    const value = structuredClone(library);
    Object.assign(value.videos[0]!, { published_source });
    expect(() => validateLibrary(value)).toThrow("Invalid or unsupported library");
  }
  Object.assign(library.videos[0]!, { published: null, published_source: "approximate" });
  expect(() => validateLibrary(library)).toThrow("Invalid or unsupported library");
});
