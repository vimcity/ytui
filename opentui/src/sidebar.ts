import type { Library, View } from "./model.js";
export type SidebarGroup = "creators" | "playlists" | "archive";
export type SidebarEntry = { label: string; view?: View; group?: SidebarGroup };
export type ExpandedGroups = Record<SidebarGroup, boolean>;
export const collapsedGroups: ExpandedGroups = {
  creators: false,
  playlists: false,
  archive: false,
};

export function viewEntries(
  library: Library,
  expanded: ExpandedGroups = collapsedGroups,
  filter = "",
): SidebarEntry[] {
  const query = filter.trim().toLocaleLowerCase();
  const entries: SidebarEntry[] = [
    { label: "Inbox", view: { kind: "inbox" } },
    { label: "Watch Later", view: { kind: "later" } },
    { label: "Viewed / history", view: { kind: "watched" } },
    { label: "Liked", view: { kind: "liked" } },
    { label: "Library", view: { kind: "all" } },
    { label: "Imported visits", view: { kind: "history" } },
    { label: "Downloads", view: { kind: "downloads" } },
    {
      label: `${expanded.creators || query ? "▾" : "▸"} Creators (${library.channels.length})`,
      group: "creators",
    },
    ...(expanded.creators || query
      ? library.channels.map((channel) => ({
          label: `  ${channel.name}`,
          view: { kind: "channel", id: channel.id } as View,
        }))
      : []),
    {
      label: `${expanded.playlists || query ? "▾" : "▸"} Playlists (${Object.keys(library.playlists).length})`,
      group: "playlists",
    },
    ...(expanded.playlists || query
      ? Object.keys(library.playlists)
          .sort()
          .map((name) => ({ label: `  # ${name}`, view: { kind: "playlist", name } as View }))
      : []),
    { label: `${expanded.archive || query ? "▾" : "▸"} Archive`, group: "archive" },
    ...(expanded.archive || query
      ? [{ label: "  Dismissed", view: { kind: "dismissed" } as View }]
      : []),
  ];
  if (!query) return entries;
  const matching: SidebarEntry[] = [];
  let group: SidebarEntry | undefined;
  for (const entry of entries) {
    if (entry.group) {
      group = entry;
      continue;
    }
    if (!entry.label.toLocaleLowerCase().includes(query)) continue;
    if (group) {
      matching.push(group);
      group = undefined;
    }
    matching.push(entry);
  }
  return matching;
}
