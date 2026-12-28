import type { ScrollBoxRenderable } from "@opentui/core";
import { useEffect, type RefObject } from "react";
import { colors } from "./theme.js";
import { Line } from "./ui.js";

type Group = { title: string; rows: [string, string][] };
const navigation: Group[] = [
  {
    title: "Move around",
    rows: [
      ["j / k · ↑ / ↓", "Move or scroll details"],
      ["Tab / Shift-Tab", "Next / previous pane"],
      ["h / l · ← / →", "Library / videos"],
      ["Home / End", "First / last item"],
      ["g / G", "Video creator / channel Shorts"],
      ["Esc", "Close, cancel, or go back"],
    ],
  },
  {
    title: "Search",
    rows: [
      ["Ctrl-F", "Search YouTube"],
      ["f", "Follow / unfollow selected creator"],
      ["o", "Open a video link"],
      ["/", "Filter the local library"],
      ["↑ / ↓ in search", "Recall past queries"],
      ["n", "Next search page"],
    ],
  },
  {
    title: "Your library",
    rows: [
      ["1", "Inbox"],
      ["2", "Watch Later"],
      ["3", "Viewed / history"],
      ["4", "Library (all cached/imported)"],
      ["5", "Liked"],
      ["6", "Imported visits"],
      ["7", "Downloads"],
    ],
  },
];
const actions: Group[] = [
  {
    title: "Play & download",
    rows: [
      ["Enter", "Open view / play video"],
      ["a", "Listen (audio only)"],
      ["x", "Stop the player"],
      ["b / Shift-B", "Download video / audio"],
    ],
  },
  {
    title: "Save & organize",
    rows: [
      ["s", "Save / unsave"],
      ["w", "Mark watched / unwatched"],
      ["d / Backspace", "Remove from current list / restore; Enter confirms"],
      ["p", "Playlist / creator commands"],
      ["Enter on group", "Expand / collapse sidebar"],
      ["u", "Follow / unfollow creator (alias for f)"],
    ],
  },
  {
    title: "Refresh & details",
    rows: [
      ["r / Shift-R", "Refresh creator / all"],
      ["m / Shift-M", "Details / force fresh"],
      ["Shift-Y", "Resolve missing titles (50 max)"],
    ],
  },
  {
    title: "Transcripts & AI",
    rows: [
      ["c", "Export comment sample"],
      ["Space", "Select videos for batch actions"],
      ["z / t", "Queue summary / transcript notes"],
      ["J / K", "Resume / pause note queue"],
      ["e / V", "Neovim / optional note preview"],
      ["v", "Ask about the transcript"],
    ],
  },
  {
    title: "Links & text",
    rows: [
      ["y", "Copy selected video URL"],
      ["[ / ]", "Previous / next detail link"],
      ["Enter / click", "Open selected link"],
      ["Drag", "Select description text"],
    ],
  },
  {
    title: "Images",
    rows: [
      ["i", "Reload selected image"],
      ["Shift-I", "Change image source"],
    ],
  },
];

function Groups({ groups, width }: { groups: Group[]; width: number }) {
  return (
    <box width={width} flexShrink={0} flexDirection="column">
      {groups.map((group) => (
        <box key={group.title} flexDirection="column" marginBottom={1} flexShrink={0}>
          <Line fg={colors.accent} bold>
            {group.title}
          </Line>
          {group.rows.map(([key, label]) => (
            <box
              key={key}
              height={label.length > width - 17 ? 2 : 1}
              flexShrink={0}
              flexDirection="row"
            >
              <box width={17} flexShrink={0}>
                <Line fg={colors.text} bold>
                  {key}
                </Line>
              </box>
              <box flexGrow={1} minWidth={1}>
                <text fg={colors.muted} wrapMode="word">
                  {label}
                </text>
              </box>
            </box>
          ))}
        </box>
      ))}
    </box>
  );
}

const matchingGroups = (groups: Group[], query: string): Group[] => {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter(([key, label]) =>
        terms.every((term) => `${group.title} ${key} ${label}`.toLowerCase().includes(term)),
      ),
    }))
    .filter((group) => group.rows.length > 0);
};

export function HelpModal({
  width,
  height,
  scrollRef,
  status,
  diagnostics,
  query,
  searching,
  onQuery,
  onSubmit,
}: {
  width: number;
  height: number;
  scrollRef: RefObject<ScrollBoxRenderable | null>;
  status: string;
  diagnostics: boolean;
  query: string;
  searching: boolean;
  onQuery: (query: string) => void;
  onSubmit: () => void;
}) {
  const modalWidth = Math.min(104, width - 4);
  const modalHeight = Math.min(36, height - 2);
  const innerWidth = modalWidth - 6;
  const columns = innerWidth >= 90;
  const columnWidth = columns ? Math.floor((innerWidth - 3) / 2) : innerWidth;
  const left = matchingGroups(navigation, query);
  const right = matchingGroups(actions, query);
  const stacked = matchingGroups(
    [
      navigation[0]!,
      actions[0]!,
      actions[1]!,
      navigation[1]!,
      actions[2]!,
      navigation[2]!,
      ...actions.slice(3),
    ],
    query,
  );
  useEffect(() => {
    scrollRef.current?.scrollTo(0);
  }, [diagnostics, columns, query, scrollRef]);
  return (
    <>
      <box
        position="absolute"
        left={0}
        top={0}
        width={width}
        height={height}
        backgroundColor={colors.black}
        opacity={0.7}
      />
      <box
        id="help-modal"
        position="absolute"
        left={Math.floor((width - modalWidth) / 2)}
        top={Math.floor((height - modalHeight) / 2)}
        width={modalWidth}
        height={modalHeight}
        border
        borderStyle="rounded"
        borderColor={colors.accent}
        backgroundColor={colors.background}
        paddingLeft={2}
        paddingRight={2}
        flexDirection="column"
      >
        <Line fg={colors.text} bold>
          {diagnostics ? "Last status / error" : "Keyboard shortcuts"}
        </Line>
        {searching ? (
          <input
            id="help-search"
            focused
            placeholder="Search shortcuts by key or action"
            value={query}
            onInput={onQuery}
            onSubmit={onSubmit}
          />
        ) : (
          <Line fg={colors.muted}>
            {diagnostics
              ? "! returns to shortcuts"
              : query
                ? `Filter: ${query} · / edit`
                : "Press / to find a shortcut"}
          </Line>
        )}
        <box height={1} flexShrink={0} />
        <scrollbox id="help-scroll" ref={scrollRef} flexGrow={1} minHeight={1} focusable={false}>
          {diagnostics ? (
            <text fg={colors.text} wrapMode="word">
              {status}
            </text>
          ) : stacked.length === 0 ? (
            <text fg={colors.muted}>No matching shortcuts. Try another word.</text>
          ) : (
            <box flexDirection={columns ? "row" : "column"}>
              {columns ? (
                <>
                  <Groups groups={left} width={columnWidth} />
                  <box width={3} flexShrink={0} />
                  <Groups groups={right} width={columnWidth} />
                </>
              ) : (
                <Groups groups={stacked} width={columnWidth} />
              )}
            </box>
          )}
        </scrollbox>
        <box height={1} flexShrink={0} />
        <Line fg={colors.muted}>
          {searching
            ? "Enter keeps filter · Esc clears search"
            : innerWidth >= 65
              ? "/ search    ↑↓ scroll    ! status    Esc / ? close    Ctrl-C quit"
              : "/ search · ↑↓ scroll · Esc close"}
        </Line>
      </box>
    </>
  );
}
