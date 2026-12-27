import { expect, test } from "bun:test";
import { collapsedGroups, viewEntries } from "../src/sidebar.js";
import { fixture } from "./fixtures.js";

test("sidebar search surfaces grouped matches without changing expansion or library state", () => {
  const library = fixture();
  library.playlists = { "Alpha projects": [library.videos[0]!.id], "Other list": [] };
  const before = JSON.stringify(library);
  const entries = viewEntries(library, collapsedGroups, " ALPHA ");
  expect(entries.filter((entry) => entry.group).map((entry) => entry.group)).toEqual([
    "creators",
    "playlists",
  ]);
  expect(entries.filter((entry) => entry.view).map((entry) => entry.view)).toEqual([
    { kind: "channel", id: library.channels[0]!.id },
    { kind: "playlist", name: "Alpha projects" },
  ]);
  expect(viewEntries(library, collapsedGroups, "not found")).toEqual([]);
  expect(viewEntries(library, collapsedGroups, "watch").map((entry) => entry.view)).toEqual([
    { kind: "later" },
  ]);
  expect(viewEntries(library).some((entry) => entry.view?.kind === "channel")).toBe(false);
  expect(JSON.stringify(library)).toBe(before);
});
