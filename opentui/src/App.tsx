import { readFile, stat } from "node:fs/promises";
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RuntimeConfig } from "./config.js";
import {
  clean,
  type Channel,
  type Library,
  type View,
  videoUrl,
  visibleVideos,
  type Video,
} from "./model.js";
import {
  cachedThumbnail,
  exportComments,
  fetchThumbnail,
  fetchVideoDetails,
  mergeRefresh,
  mergeVideoDetails,
  resolveCreator,
  refreshChannel,
  stopPlayer,
} from "./services.js";
import { openVideoUrl, resultVideos, retainVideo, searchVideos } from "./search.js";
import { playMedia, downloadVideo, deleteDownload } from "./media.js";
import { NoteQueue, type NoteKind } from "./noteQueue.js";
import { retryNoteQueue } from "./noteQueueOps.js";
import { extractVideo } from "./extract.js";
import { manageLibrary } from "./manage.js";
import { loadVisibleThumbnails } from "./thumbnails.js";
import { HelpModal } from "./HelpModal.js";
import { indexMetadata } from "./indexing.js";
import { viewEntries, collapsedGroups, type ExpandedGroups } from "./sidebar.js";
import { Detail } from "./Detail.js";
import { CompactPreview } from "./CompactPreview.js";
import { compactStatus, KeyHints, SmallTerminal } from "./Chrome.js";
import { VideoMeta } from "./VideoMeta.js";
import {
  classifyLink,
  descriptionParts,
  openExternalLink,
  previewLinkedPlaylist,
} from "./links.js";
import { SearchRow, SEARCH_ROW_HEIGHT } from "./SearchRow.js";
import { appendSearchHistory, loadSearchHistory, matchSearchHistory } from "./history.js";
import { refreshCreators } from "./refresh.js";
import type { LibraryStore } from "./storage.js";
import { colors, infoColors } from "./theme.js";
import { EmptyState, Line, Pane } from "./ui.js";

type Focus = "sidebar" | "videos" | "details";

function useCursor<T>(initial: T) {
  const [value, render] = useState(initial);
  const cursor = useRef(initial);
  const set = (next: T | ((current: T) => T)) => {
    cursor.current =
      typeof next === "function" ? (next as (current: T) => T)(cursor.current) : next;
    render(cursor.current);
  };
  return [value, set, cursor] as const;
}
const message = (error: unknown) =>
  clean(String(error instanceof Error ? error.message : error), 3000);
export const pageStart = (index: number, capacity: number) =>
  Math.floor(index / Math.max(1, capacity)) * Math.max(1, capacity);

export const App = ({
  store,
  config,
  directory,
  onQuit,
  initialUrl,
  onOpenNote,
  onRegisterShutdown,
  onCopyUrl,
  onStartNoteWorker,
  noteConfigPath,
}: {
  noteConfigPath?: string;
  onStartNoteWorker?: () => void;
  onCopyUrl?: (url: string, signal: AbortSignal) => Promise<string>;
  onOpenNote?: (path: string) => Promise<void>;
  onRegisterShutdown?: (close: () => Promise<void>) => void;
  initialUrl?: string | undefined;
  store: LibraryStore;
  config: RuntimeConfig;
  directory: string;
  onQuit: () => Promise<void>;
}) => {
  const { width, height } = useTerminalDimensions();
  const [imageMode, setImageMode] = useState<RuntimeConfig["thumbnailMode"] | null>(null);
  const thumbnailConfig = useMemo(
    () => (imageMode === null ? config : { ...config, thumbnailMode: imageMode }),
    [config, imageMode, config.curl, config.imageProtocol, config.thumbnailMode],
  );
  const [library, setLibrary] = useState(store.current);
  const [view, setView, viewCursor] = useCursor<View>({ kind: "inbox" });
  const [linkIndex, setLinkIndex, linkCursor] = useCursor(-1);
  const [focus, setFocus, focusCursor] = useCursor<Focus>(
    width < 120 || height < 24 ? "videos" : "sidebar",
  );
  const [expanded, setExpanded, expandedCursor] = useCursor<ExpandedGroups>({ ...collapsedGroups });
  const [sidebarIndex, setSidebarIndex, sidebarCursor] = useCursor(0);
  const [videoIndex, setVideoIndex, videoCursor] = useCursor(0);
  const [filter, setFilter, filterCursor] = useCursor("");
  const [editingFilter, setEditingFilter] = useState<"sidebar" | "videos" | null>(null);
  const [sidebarFilter, setSidebarFilter, sidebarFilterCursor] = useCursor("");
  const [inputMode, setInputMode] = useState<"search" | "url" | "manage" | "question" | null>(null);
  const [inputText, setInputText] = useState("");
  const [searchHistory, setSearchHistory] = useState<string[]>(() => loadSearchHistory(directory));
  const inputTarget = useRef<Video | null>(null);
  const historyIndex = useRef(-1);
  const historyMatches = useRef<string[]>([]);
  const historyDraft = useRef("");
  const [remote, setRemote, remoteCursor] = useCursor(false);
  const [results, setResults, resultsCursor] = useCursor<Video[]>([]);
  const [remoteTitle, setRemoteTitle] = useState("Search results");
  const searchCursor = useRef<{ query: string; page: number; hasMore: boolean } | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  // Native Kitty images can cover modal text; unmount images without changing fetch config.
  const showThumbnails = !showHelp;
  const [helpDetails, setHelpDetails] = useState(false);
  const [helpQuery, setHelpQuery] = useState("");
  const [helpSearching, setHelpSearching] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("Local library · No refresh requested.");
  const [busy, setBusy] = useState(false);
  const [imageVersion, setImageVersion] = useState(0);
  const [, repaintThumbnails] = useState(0);
  const [thumbnailErrors, setThumbnailErrors] = useState<Record<string, string>>({});
  const job = useRef<AbortController | null>(null);
  const foregroundTask = useRef<Promise<void> | null>(null);
  const thumbnailJob = useRef<AbortController | null>(null);
  const thumbnailQueue = useRef<Promise<void>>(Promise.resolve());
  const [thumbnailStatus, setThumbnailStatus] = useState<{ id: string; text: string } | null>(null);
  const closing = useRef(false);
  const description = useRef<ScrollBoxRenderable | null>(null);
  const helpScroll = useRef<ScrollBoxRenderable | null>(null);
  const [marked, setMarked] = useState<Map<string, Video>>(new Map());
  const [confirmation, setConfirmation] = useState<
    | { kind: "remove-saved"; id: string; title: string }
    | { kind: "remove-playlist"; id: string; title: string; playlist: string }
    | { kind: "unlike"; id: string; title: string }
    | { kind: "dismiss"; id: string; title: string }
    | { kind: "clear-viewed"; id: string; title: string }
    | { kind: "clear-visits"; id: string; title: string }
    | { kind: "delete-download"; id: string; title: string }
    | { kind: "unsubscribe"; id: string; name: string }
    | null
  >(null);
  const confirmationRef = useRef<typeof confirmation>(null);
  const askConfirmation = (next: typeof confirmation) => {
    confirmationRef.current = next;
    setConfirmation(next);
  };
  const [, redrawNotes] = useState(0);
  const [notes] = useState(() => {
    try {
      return {
        queue: new NoteQueue(
          directory,
          () => {
            if (!onStartNoteWorker) throw new Error("Note worker launcher is unavailable");
            onStartNoteWorker();
          },
          () => {
            if (!closing.current) redrawNotes((n) => n + 1);
          },
          noteConfigPath,
        ),
        error: "",
      };
    } catch (error) {
      return { queue: null, error: message(error) };
    }
  });
  const lastNoteNotice = useRef("");
  useEffect(() => {
    const latest = [...(notes.queue?.jobs ?? [])]
      .reverse()
      .find((entry) => entry.state === "done" || entry.state === "failed");
    if (latest && latest.id !== lastNoteNotice.current) {
      lastNoteNotice.current = latest.id;
      setStatus(
        latest.state === "done"
          ? `Note saved: ${latest.path} · e opens in Neovim`
          : `Note failed: ${latest.error}`,
      );
    }
  }, [notes.queue?.jobs]);
  useEffect(() => {
    onRegisterShutdown?.(async () => {
      closing.current = true;
      job.current?.abort();
      thumbnailJob.current?.abort();
      const results = await Promise.allSettled([foregroundTask.current, notes.queue?.close()]);
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    });
    return () => {
      void notes.queue?.close().catch(() => {});
    };
  }, []);
  const queueNotes = async (kind: NoteKind) => {
    try {
      if (!notes.queue) throw new Error(notes.error);
      const targets = marked.size
        ? [...marked.values()].map(
            (video) => store.current.videos.find((v) => v.id === video.id) ?? video,
          )
        : getSelected()
          ? [getSelected()!]
          : [];
      if (!targets.length) {
        setStatus("Select a video first.");
        return;
      }
      const count = await retryNoteQueue(() => notes.queue!.enqueue(targets, kind));
      if (!closing.current) {
        setStatus(
          `${count} ${kind} job(s) queued · continues after quit · e opens latest note · K pauses`,
        );
        setMarked(new Map());
      }
    } catch (error) {
      if (!closing.current) setStatus(message(error));
    }
  };

  useEffect(
    () => () => {
      closing.current = true;
      job.current?.abort();
      thumbnailJob.current?.abort();
    },
    [],
  );
  const entries = useMemo(
    () => viewEntries(library, expanded, sidebarFilter),
    [library, expanded, sidebarFilter],
  );
  const videos = useMemo(
    () => (remote ? resultVideos(results, library) : visibleVideos(library, view, filter)),
    [library, view, filter, remote, results],
  );
  const selected = videos[Math.min(videoIndex, Math.max(0, videos.length - 1))] ?? null;
  const detailLinks = useMemo(
    () =>
      selected
        ? [
            ...descriptionParts(
              (selected.description ?? "")
                .split("\n")
                .map((line) => clean(line, 10_000))
                .join("\n"),
            ).flatMap((part) => (part.url ? [part.url] : [])),
            videoUrl(selected),
          ]
        : [],
    [selected?.id, selected?.description],
  );
  useEffect(() => {
    setLinkIndex(-1);
  }, [selected?.id, selected?.description]);
  useEffect(() => {
    setVideoIndex((index) => Math.min(index, Math.max(0, videos.length - 1)));
  }, [videos.length]);
  useEffect(() => {
    setSidebarIndex((index) => Math.min(index, Math.max(0, entries.length - 1)));
  }, [entries.length]);

  const [channelPage, setChannelPage] = useState<{
    channel: Channel;
    feed: "videos" | "shorts";
  } | null>(null);
  const showStatus = Boolean(
    confirmation ||
      busy ||
      status !== "Local library · No refresh requested." ||
      notes.error ||
      notes.queue?.error ||
      notes.queue?.jobs.length ||
      marked.size,
  );
  const bodyHeight = Math.max(
    1,
    height - 2 - (showStatus ? 1 : 0) - (inputMode || editingFilter ? 1 : 0),
  );
  const wide = width >= 120 && height >= 24;
  useEffect(() => {
    if (!wide && (width < 90 || height < 24) && focusCursor.current === "sidebar")
      setFocus("videos");
  }, [width, height]);
  const sidebarWidth = 26;
  const detailWidth = Math.floor(width * 0.38);
  const showSidebar = !remote || focus === "sidebar";
  const paired = !wide && width >= 90 && height >= 24 && !remote && focus !== "details";
  const listWidth = paired
    ? width - sidebarWidth - 1
    : wide
      ? width - (showSidebar ? sidebarWidth + 1 : 0) - detailWidth - 1
      : width;
  const compactPreviewHeight =
    !wide && !remote && focus !== "details" && selected && thumbnailConfig.thumbnailMode !== "off"
      ? Math.min(8, Math.max(5, Math.floor(bodyHeight * 0.3)))
      : 0;
  const listHeight = Math.max(
    1,
    bodyHeight - (compactPreviewHeight ? compactPreviewHeight + 1 : 0),
  );
  const sidebarCapacity = Math.max(1, listHeight - 2);
  const visualSearch = remote && thumbnailConfig.thumbnailMode !== "off";
  const videoCapacity = Math.max(
    1,
    Math.floor(
      (listHeight - 2 - (remote && channelPage ? 1 : 0)) / (visualSearch ? SEARCH_ROW_HEIGHT : 3),
    ),
  );
  const sidebarStart = pageStart(sidebarIndex, sidebarCapacity);
  const videoStart = pageStart(videoIndex, videoCapacity);
  const [thumbnailBrowsing, setThumbnailBrowsing] = useState(false);
  const thumbnailTargets =
    (remote || (thumbnailBrowsing && focus !== "sidebar")) &&
    width >= 50 &&
    height >= 16 &&
    thumbnailConfig.thumbnailMode !== "off"
      ? [
          ...new Map(
            [
              ...(selected ? [selected] : []),
              ...(remote && focus === "videos"
                ? videos.slice(videoStart, videoStart + videoCapacity)
                : []),
            ].map((v) => [v.id, v]),
          ).values(),
        ].filter((video) => remote || !cachedThumbnail(video, thumbnailConfig, directory))
      : [];
  const thumbnailKey = thumbnailTargets.map((v) => v.id).join(",");
  useEffect(() => {
    if (!thumbnailKey) {
      setThumbnailStatus(null);
      return;
    }
    const controller = new AbortController();
    thumbnailJob.current = controller;
    if (selected && !cachedThumbnail(selected, thumbnailConfig, directory))
      setThumbnailStatus({ id: selected.id, text: "Loading thumbnail… · Esc cancels" });
    thumbnailQueue.current = thumbnailQueue.current
      .then(async () => {
        if (!remote) await Bun.sleep(150);
        controller.signal.throwIfAborted();
        await loadVisibleThumbnails(
          thumbnailTargets,
          thumbnailConfig,
          directory,
          controller.signal,
          (id, error) => {
            if (closing.current || controller.signal.aborted) return;
            if (error) {
              setThumbnailErrors((current) => ({ ...current, [id]: error }));
              if (id === selected?.id)
                setStatus(
                  `Thumbnail ${thumbnailConfig.thumbnailMode}: ${message(error)} · Shift-I changes source; i retries`,
                );
            }
            if (id === selected?.id)
              setThumbnailStatus(
                error ? { id, text: `i: retry thumbnail · ${message(error)}` } : null,
              );
            repaintThumbnails((version) => version + 1);
          },
        );
      })
      .catch(() => {
        if (thumbnailJob.current === controller && !closing.current && selected)
          setThumbnailStatus({ id: selected.id, text: "Thumbnail cancelled. i: retry." });
      })
      .finally(() => {
        if (thumbnailJob.current === controller) thumbnailJob.current = null;
      });
    return () => {
      controller.abort();
    };
  }, [thumbnailKey, thumbnailConfig, directory]);

  const commit = (transform: (current: Library) => Library) => {
    if (closing.current) return;
    const selectedId = getSelected()?.id;
    const next = store.update(transform);
    setLibrary(next);
    if (selectedId && !remoteCursor.current) {
      const index = visibleVideos(next, viewCursor.current, filterCursor.current).findIndex(
        (v) => v.id === selectedId,
      );
      if (index >= 0) setVideoIndex(index);
    }
  };
  const runJob = (label: string, action: (signal: AbortSignal) => Promise<string>) => {
    if (job.current || closing.current) {
      setStatus("A job is running; Esc cancels it.");
      return;
    }
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setStatus(label);
    const work: Promise<void> = Promise.resolve()
      .then(() => action(controller.signal))
      .then((result) => {
        if (!closing.current) setStatus(result);
      })
      .catch((error: unknown) => {
        if (!closing.current)
          setStatus(
            controller.signal.aborted
              ? "Job cancelled; prior successful changes kept."
              : message(error),
          );
      })
      .finally(() => {
        if (job.current === controller) job.current = null;
        if (!closing.current) setBusy(false);
        if (foregroundTask.current === work) foregroundTask.current = null;
      });
    foregroundTask.current = work;
  };
  const activate = (next: View) => {
    if (next.kind === "channel") setExpanded((current) => ({ ...current, creators: true }));
    if (next.kind === "playlist") setExpanded((current) => ({ ...current, playlists: true }));
    if (next.kind === "dismissed") setExpanded((current) => ({ ...current, archive: true }));
    setRemote(false);
    setView(next);
    setVideoIndex(0);
    setFocus("videos");
    const index = viewEntries(
      store.current,
      expandedCursor.current,
      sidebarFilterCursor.current,
    ).findIndex((entry) => JSON.stringify(entry.view) === JSON.stringify(next));
    if (index >= 0) setSidebarIndex(index);
  };
  const refresh = (all: boolean) => {
    const target =
      focusCursor.current === "sidebar"
        ? viewEntries(store.current, expandedCursor.current, sidebarFilterCursor.current)[
            sidebarCursor.current
          ]?.view
        : viewCursor.current;
    const channels = all
      ? store.current.channels
      : target?.kind === "channel"
        ? store.current.channels.filter((channel) => channel.id === target.id)
        : [];
    if (!channels.length) {
      setStatus("Highlight a creator first, or Shift-R for all configured creators.");
      return;
    }
    runJob(`Checking ${channels.length} creator(s)…`, async (signal) => {
      const result = await refreshCreators(channels, config, signal, {
        onResult: (update) => {
          const known = new Set(store.current.videos.map((video) => video.id));
          const added = update.videos.filter((video) => !known.has(video.id)).length;
          commit((current) => mergeRefresh(current, update));
          return { added, existing: update.videos.length - added };
        },
        onProgress: (progress) => {
          if (!closing.current)
            setStatus(
              `Checked ${progress.completed}/${progress.total} creators · ${progress.active.length} active · ${progress.newVideos} new · ${progress.existingVideos} existing${progress.active.length ? ` · ${progress.active.map((name) => clean(name, 100)).join(", ")}` : ""}`,
            );
        },
      });
      let detailStatus = "";
      // Bulk discovery stays lightweight. A single-creator rich refresh hydrates at most one video.
      if (!all && config.metadata === "rich") {
        const current = getSelected();
        const candidate =
          current?.channel_id === channels[0]!.id
            ? current
            : visibleVideos(store.current, { kind: "channel", id: channels[0]!.id }, "")[0];
        if (candidate) {
          signal.throwIfAborted();
          setStatus("Uploads saved; resolving one video's details…");
          const details = await fetchVideoDetails(candidate, config, signal);
          signal.throwIfAborted();
          if (!details.cached) commit((library) => mergeVideoDetails(library, details.video));
          detailStatus = details.cached ? " · details cached" : " · one video's details updated";
        }
      }
      return `Checked ${result.completed} creator(s): ${result.newVideos} new, ${result.existingVideos} existing; saved${detailStatus}.`;
    });
  };
  const getSelected = () =>
    (remoteCursor.current
      ? resultVideos(resultsCursor.current, store.current)
      : visibleVideos(store.current, viewCursor.current, filterCursor.current))[
      videoCursor.current
    ] ?? null;
  const submitRemote = (mode: "search" | "url", text: string, page = 1) => {
    if (job.current) {
      setStatus("A job is running; Esc cancels it.");
      return;
    }
    if (!text.trim()) {
      setStatus("Enter a query or YouTube video URL.");
      return;
    }
    setInputMode(null);
    setChannelPage(null);
    runJob(
      mode === "url" ? "Resolving YouTube URL…" : `Searching YouTube · page ${page}…`,
      async (signal) => {
        if (mode === "url") {
          const video = await openVideoUrl(text, config, signal);
          signal.throwIfAborted();
          if (closing.current) return "Closed";
          setResults([video]);
          searchCursor.current = null;
          setRemoteTitle("Opened URL · temporary");
        } else {
          const result = await searchVideos(text, page, config, signal);
          signal.throwIfAborted();
          if (closing.current) return "Closed";
          setResults(result.videos);
          searchCursor.current = { query: text, page, hasMore: result.hasMore };
          try {
            setSearchHistory(appendSearchHistory(directory, text));
          } catch {
            setStatus("Results loaded; search history could not be saved.");
          }
          setRemoteTitle(`YouTube: ${clean(text, 100)} · page ${page}`);
          setRemote(true);
          setVideoIndex(0);
          setFocus("videos");
          return `${result.videos.length} results · YouTube order · ${result.skipped} unavailable · ${result.hasMore ? "n: next page" : "End of results; refine query"}`;
        }
        setRemote(true);
        setVideoIndex(0);
        setFocus("videos");
        return "URL opened; not saved or subscribed. Enter plays · s saves to Watch Later.";
      },
    );
  };
  const openChannel = (channel: Channel, feed: "videos" | "shorts" = "videos", force = false) => {
    const show = (items: Video[]) => {
      setChannelPage({ channel, feed });
      setResults(items);
      searchCursor.current = null;
      setRemoteTitle(`${channel.name} · ${feed}`);
      setRemote(true);
      setVideoIndex(0);
      setFocus("videos");
    };
    const cached = store.current.videos.filter((video) => video.channel_id === channel.id);
    if (feed === "videos" && !force && cached.length) {
      show(cached);
      setStatus(
        "Cached channel videos · r loads recent uploads · G opens Shorts · nothing subscribed.",
      );
      return;
    }
    runJob(`Loading channel ${feed}…`, async (signal) => {
      const result = await refreshChannel(channel, config, signal, feed);
      signal.throwIfAborted();
      if (!closing.current) show(result.videos);
      return `Channel ${feed} · ${result.videos.length} results · finite preview, not subscribed or saved.`;
    });
  };
  const openDescriptionLink = (url: string) => {
    if (showHelp || draft || inputMode || editingFilter || closing.current) return;
    try {
      const target = classifyLink(url);
      if (target.kind === "video") {
        const id = new URL(target.url).searchParams.get("v");
        const cached = store.current.videos.find((video) => video.id === id);
        if (cached) {
          setChannelPage(null);
          setResults([cached]);
          searchCursor.current = null;
          setRemoteTitle("Linked video · cached");
          setRemote(true);
          setVideoIndex(0);
          setFocus("videos");
          setStatus("Opened cached video. Enter plays; no automatic playback.");
        } else submitRemote("url", target.url);
        return;
      }
      if (target.kind === "search") {
        setChannelPage(null);
        submitRemote("search", target.query);
        return;
      }
      if (target.kind === "unsupported") {
        setStatus(
          "This YouTube link is not supported internally. Video, creator, playlist and search links are supported.",
        );
        return;
      }
      if (target.kind === "external") {
        runJob("Opening external link in your browser…", async (signal) => {
          await openExternalLink(target.url, signal);
          return "Opened external link in the browser.";
        });
        return;
      }
      if (target.kind === "creator") {
        runJob("Resolving creator…", async (signal) => {
          const channel = await resolveCreator(target.url, config, signal);
          const result = await refreshChannel(channel, config, signal);
          signal.throwIfAborted();
          if (!closing.current) {
            setChannelPage({ channel, feed: "videos" });
            setResults(result.videos);
            searchCursor.current = null;
            setRemoteTitle(`${channel.name} · videos`);
            setRemote(true);
            setVideoIndex(0);
            setFocus("videos");
          }
          return "Channel preview opened; nothing followed or saved.";
        });
        return;
      }
      setChannelPage(null);
      runJob(`Opening linked ${target.kind} inside ytui…`, async (signal) => {
        const preview = await previewLinkedPlaylist(target.url, config, signal);
        signal.throwIfAborted();
        if (!closing.current) {
          setResults(preview.videos);
          searchCursor.current = null;
          setRemoteTitle(`${preview.title} · preview`);
          setRemote(true);
          setVideoIndex(0);
          setFocus("videos");
        }
        return `Opened ${preview.videos.length} linked videos · finite preview · nothing subscribed or saved.`;
      });
    } catch (error) {
      setStatus(message(error));
    }
  };
  const reviewExtraction = async (video: Video, question: string | null, signal: AbortSignal) => {
    const path = await extractVideo(video, config, directory, question, signal);
    signal.throwIfAborted();
    return `Note saved: ${path}`;
  };
  const submitInput = (text: string) => {
    if (inputMode === "search" || inputMode === "url") {
      submitRemote(inputMode, text);
      return;
    }
    const target = inputTarget.current;
    if (inputMode === "manage") {
      if (/^subscribe https?:\/\//.test(text)) {
        const url = text.slice(10).trim();
        setInputMode(null);
        runJob("Resolving chosen creator…", async (signal) => {
          const channel = await resolveCreator(url, config, signal);
          signal.throwIfAborted();
          commit((current) =>
            current.channels.some((c) => c.id === channel.id)
              ? current
              : { ...current, channels: [...current.channels, channel] },
          );
          return "Creator followed. No uploads imported; refresh explicitly.";
        });
        return;
      }
      try {
        commit((current) => {
          const retained = target ? retainVideo(current, target) : current;
          return manageLibrary(
            text.startsWith("add ") ? retained : current,
            text,
            target?.id ?? null,
          );
        });
        setStatus("Library change saved. Delete only removes the local playlist, not its videos.");
        setInputMode(null);
      } catch (error) {
        setStatus(message(error));
      }
    } else if (inputMode === "question" && target) {
      setInputMode(null);
      runJob("Asking the configured model about this transcript…", async (signal) =>
        reviewExtraction(target, text, signal),
      );
    } else setStatus("Select a video first.");
  };
  const started = useRef(false);
  useEffect(() => {
    if (initialUrl && !started.current) {
      started.current = true;
      submitRemote("url", initialUrl);
    }
  }, [initialUrl]);
  const play = (audio = false) => {
    const selected = getSelected();
    if (!selected) return;
    try {
      runJob("Starting player…", async () => {
        await playMedia(selected, config, directory, audio, (error) => {
          if (!closing.current)
            setStatus(error ? message(error) : "Player closed. Watched state is manual (w).");
        });
        return `Player starting: ${clean(selected.title, 500)}`;
      });
    } catch (error) {
      setStatus(message(error));
    }
  };

  useKeyboard((event) => {
    if (event.defaultPrevented) return;
    const entries = viewEntries(store.current, expandedCursor.current, sidebarFilterCursor.current);
    const key = event.name.toLowerCase();
    const selected = getSelected();
    const shifted =
      event.shift ||
      (event.sequence === event.sequence?.toUpperCase() &&
        event.sequence?.toLowerCase() !== event.sequence);
    if (
      (key === "q" &&
        (width < 50 || height < 16 || (!editingFilter && !inputMode && !showHelp && !draft))) ||
      (event.ctrl && key === "c")
    ) {
      closing.current = true;
      job.current?.abort();
      thumbnailJob.current?.abort();
      void onQuit();
      return;
    }
    if (key === "escape") {
      event.preventDefault();
      if (confirmationRef.current) askConfirmation(null);
      else if (draft) setDraft(null);
      else if (showHelp && helpSearching) {
        setHelpSearching(false);
        setHelpQuery("");
      } else if (showHelp) setShowHelp(false);
      else if (inputMode) setInputMode(null);
      else if (editingFilter) {
        if (editingFilter === "sidebar") {
          setSidebarFilter("");
          setSidebarIndex(0);
        } else {
          setFilter("");
          setVideoIndex(0);
        }
        setEditingFilter(null);
      } else if (job.current) job.current.abort();
      else if (thumbnailJob.current) thumbnailJob.current.abort();
      else if (focusCursor.current === "details" && linkCursor.current >= 0) setLinkIndex(-1);
      else if (remoteCursor.current) activate(viewCursor.current);
      else if (focusCursor.current === "sidebar" && sidebarFilter) {
        setSidebarFilter("");
        setSidebarIndex(0);
      } else if (filter) {
        setFilter("");
        setVideoIndex(0);
      }
      return;
    }
    if (showHelp || draft) {
      if (showHelp && helpSearching) {
        if (key === "down" || key === "up") {
          event.preventDefault();
          helpScroll.current?.scrollBy(key === "down" ? 1 : -1);
        }
        return;
      }
      if (showHelp && (key === "/" || event.sequence === "/")) {
        event.preventDefault();
        setHelpDetails(false);
        setHelpSearching(true);
        return;
      }
      if (key === "q" || key === "?") {
        setShowHelp(false);
        setDraft(null);
      }
      if (showHelp && (key === "!" || event.sequence === "!")) setHelpDetails((value) => !value);
      if (key === "j" || key === "down") helpScroll.current?.scrollBy(1);
      if (key === "k" || key === "up") helpScroll.current?.scrollBy(-1);
      if (key === "pagedown") helpScroll.current?.scrollBy(Math.max(1, height - 10));
      if (key === "pageup") helpScroll.current?.scrollBy(-Math.max(1, height - 10));
      if (key === "home") helpScroll.current?.scrollTo(0);
      if (key === "end") helpScroll.current?.scrollTo(helpScroll.current.scrollHeight);
      return;
    }
    const pendingConfirmation = confirmationRef.current;
    if (pendingConfirmation) {
      if (key === "enter" || key === "return") {
        try {
          if (pendingConfirmation.kind === "unsubscribe") {
            commit((current) =>
              manageLibrary(current, `unsubscribe ${pendingConfirmation.id}`, null),
            );
            setStatus(
              `Unfollowed ${clean(pendingConfirmation.name, 300)}. Saved and cached videos kept.`,
            );
          } else if (pendingConfirmation.kind === "delete-download") {
            const target = store.current.videos.find(
              (video) => video.id === pendingConfirmation.id,
            );
            if (!target?.download) throw new Error("Local download not found");
            runJob("Deleting selected local download…", async () => {
              await deleteDownload(target, directory);
              commit((current) => ({
                ...current,
                videos: current.videos.map((video) => {
                  if (video.id !== target.id) return video;
                  const { download: _download, ...withoutDownload } = video;
                  return withoutDownload;
                }),
              }));
              return `Local download deleted: ${clean(pendingConfirmation.title, 300)}`;
            });
          } else {
            commit((current) => ({
              ...current,
              ...(pendingConfirmation.kind === "remove-playlist"
                ? {
                    playlists: {
                      ...current.playlists,
                      [pendingConfirmation.playlist]: current.playlists[
                        pendingConfirmation.playlist
                      ]!.filter((id) => id !== pendingConfirmation.id),
                    },
                  }
                : {}),
              videos: current.videos.map((video) =>
                video.id !== pendingConfirmation.id
                  ? video
                  : pendingConfirmation.kind === "remove-saved"
                    ? { ...video, later: false }
                    : pendingConfirmation.kind === "unlike"
                      ? { ...video, liked: false }
                      : pendingConfirmation.kind === "clear-viewed"
                        ? { ...video, watched: false, history_events: [] }
                        : pendingConfirmation.kind === "clear-visits"
                          ? { ...video, history_events: [] }
                          : { ...video, dismissed: true },
              ),
            }));
            setStatus(
              pendingConfirmation.kind === "remove-saved"
                ? `Removed from Watch Later: ${clean(pendingConfirmation.title, 500)}`
                : pendingConfirmation.kind === "remove-playlist"
                  ? `Removed from ${clean(pendingConfirmation.playlist, 100)}`
                  : pendingConfirmation.kind === "unlike"
                    ? `Removed from Liked: ${clean(pendingConfirmation.title, 500)}`
                    : pendingConfirmation.kind === "clear-viewed"
                      ? `Removed from Viewed/history: ${clean(pendingConfirmation.title, 500)}`
                      : pendingConfirmation.kind === "clear-visits"
                        ? `Removed imported visits: ${clean(pendingConfirmation.title, 500)}`
                        : `Dismissed: ${clean(pendingConfirmation.title, 500)}`,
            );
          }
        } catch (error) {
          setStatus(message(error));
        }
        askConfirmation(null);
      }
      return;
    }
    if (width < 50 || height < 16) return;
    if (inputMode === "search" && (key === "up" || key === "down")) {
      event.preventDefault();
      if (historyIndex.current < 0) {
        historyMatches.current = matchSearchHistory(searchHistory, inputText);
        historyDraft.current = inputText;
      }
      const matches = historyMatches.current;
      if (!matches.length) return;
      const next =
        key === "up"
          ? Math.min(matches.length - 1, historyIndex.current + 1)
          : historyIndex.current - 1;
      historyIndex.current = next;
      setInputText(next < 0 ? historyDraft.current : matches[next]!);
      return;
    }
    if (editingFilter || inputMode) return;
    if (
      [
        "j",
        "k",
        "up",
        "down",
        "home",
        "end",
        "pagedown",
        "pageup",
        "tab",
        "h",
        "l",
        "return",
        "enter",
      ].includes(key)
    )
      setThumbnailBrowsing(true);
    if (
      (key === "[" || key === "]" || event.sequence === "[" || event.sequence === "]") &&
      detailLinks.length
    ) {
      const forward = key === "]" || event.sequence === "]";
      setFocus("details");
      setLinkIndex((index) =>
        index < 0
          ? forward
            ? 0
            : detailLinks.length - 1
          : (index + (forward ? 1 : detailLinks.length - 1)) % detailLinks.length,
      );
      return;
    }
    if (key === "p" || (key === "v" && !shifted)) {
      inputTarget.current = selected;
      setInputText("");
      setInputMode(key === "p" ? "manage" : "question");
      return;
    }
    if (key === "space" || event.sequence === " ") {
      if (selected && focusCursor.current !== "sidebar")
        setMarked((current) => {
          const next = new Map(current);
          if (next.has(selected.id)) next.delete(selected.id);
          else if (next.size < 100) next.set(selected.id, selected);
          return next;
        });
      return;
    }
    if ((key === "j" || key === "k") && shifted) {
      if (!notes.queue) {
        setStatus(notes.error);
        return;
      }
      const queue = notes.queue;
      void retryNoteQueue(() => (key === "j" ? queue.resume() : queue.pause()))
        .then(() => {
          if (!closing.current)
            setStatus(key === "j" ? "Resumed note jobs." : "Note queue paused; J resumes.");
        })
        .catch((error) => {
          if (!closing.current) setStatus(message(error));
        });
      return;
    }
    if (key === "e") {
      const latest = [...(notes.queue?.jobs ?? [])]
        .reverse()
        .find((entry) => entry.path && (entry.state === "done" || entry.state === "failed"));
      if (!latest?.path) {
        setStatus("No completed note yet.");
        return;
      }
      if (!onOpenNote) {
        setStatus(`Note saved: ${latest.path}`);
        return;
      }
      void onOpenNote(latest.path).catch((error) => {
        if (!closing.current) setStatus(message(error));
      });
      return;
    }
    if (key === "v" && shifted) {
      const latest = [...(notes.queue?.jobs ?? [])]
        .reverse()
        .find((entry) => entry.path && (entry.state === "done" || entry.state === "failed"));
      if (latest?.path)
        runJob("Opening optional note preview…", async (signal) => {
          if ((await stat(latest.path!)).size > 2 * 1024 * 1024)
            throw new Error("Note too large for TUI preview; e opens it in Neovim.");
          const text = await readFile(latest.path!, "utf8");
          signal.throwIfAborted();
          if (!closing.current) setDraft(text);
          return "Note preview · Esc returns.";
        });
      return;
    }
    if (key === "z" || key === "t") {
      void queueNotes(key === "z" ? "summary" : "transcript");
      return;
    }
    if (key === "g" && selected) {
      if (!/^UC[\w-]{22}$/.test(selected.channel_id)) {
        setStatus("Creator unknown; m loads video details first.");
        return;
      }
      openChannel(
        {
          id: selected.channel_id,
          name: selected.channel,
          url: `https://www.youtube.com/channel/${selected.channel_id}`,
          refreshed_at: 0,
        },
        shifted ? "shorts" : "videos",
      );
      return;
    }
    if ((key === "u" || key === "f") && selected && !(key === "f" && (shifted || event.ctrl))) {
      if (!/^UC[\w-]{22}$/.test(selected.channel_id)) {
        setStatus("Creator unknown; m loads video details first.");
        return;
      }
      const followed = store.current.channels.find((channel) => channel.id === selected.channel_id);
      if (followed) {
        askConfirmation({ kind: "unsubscribe", id: followed.id, name: followed.name });
      } else {
        try {
          commit((current) => {
            const next = manageLibrary(current, `subscribe ${selected.channel_id}`, selected.id);
            return {
              ...next,
              channels: next.channels.map((channel) =>
                channel.id === selected.channel_id && selected.channel
                  ? { ...channel, name: selected.channel }
                  : channel,
              ),
            };
          });
          setStatus("Creator followed locally. Refresh explicitly.");
        } catch (error) {
          setStatus(message(error));
        }
      }
      return;
    }
    if ((key === "f" && (shifted || event.ctrl)) || key === "o") {
      setInputText("");
      historyIndex.current = -1;
      setInputMode(key === "f" ? "search" : "url");
      return;
    }
    if (key === "n" && remoteCursor.current) {
      const search = searchCursor.current;
      if (search?.hasMore) submitRemote("search", search.query, search.page + 1);
      else setStatus("No more search pages; f starts a new query.");
      return;
    }
    if (key === "?" || event.sequence === "?") {
      setHelpDetails(false);
      setHelpQuery("");
      setHelpSearching(false);
      setShowHelp(true);
      return;
    }
    if (key === "/" || event.sequence === "/") {
      const target = focusCursor.current === "sidebar" ? "sidebar" : "videos";
      if (target === "videos") setRemote(false);
      setEditingFilter(target);
      return;
    }
    if (key === "tab") {
      const panes: Focus[] = ["sidebar", "videos", "details"];
      setFocus((current) => panes[(panes.indexOf(current) + (shifted ? 2 : 1)) % 3]!);
      return;
    }
    if (key === "h" || key === "left") {
      setFocus("sidebar");
      return;
    }
    if (key === "l" || key === "right") {
      setFocus("videos");
      return;
    }
    if (["j", "down", "k", "up", "g", "home", "end"].includes(key)) {
      const down = key === "j" || key === "down";
      const edge = key === "g" || key === "home" || key === "end";
      const last = key === "end" || (key === "g" && shifted);
      if (focusCursor.current === "details") {
        setLinkIndex(-1);
        const box = description.current;
        if (edge) box?.scrollTo(last ? box.scrollHeight : 0);
        else box?.scrollBy(down ? 1 : -1);
        return;
      }
      const size = focusCursor.current === "sidebar" ? entries.length : videos.length;
      const update = (index: number) =>
        edge
          ? last
            ? Math.max(0, size - 1)
            : 0
          : Math.min(Math.max(0, size - 1), Math.max(0, index + (down ? 1 : -1)));
      if (focusCursor.current === "sidebar") setSidebarIndex(update);
      else setVideoIndex(update);
      return;
    }
    if (key === "return" || key === "enter") {
      if (focusCursor.current === "sidebar") {
        const entry = entries[sidebarCursor.current];
        if (entry?.group)
          setExpanded((current) => ({ ...current, [entry.group!]: !current[entry.group!] }));
        else if (entry?.view) activate(entry.view);
      } else if (focusCursor.current === "details" && linkCursor.current >= 0) {
        const url = detailLinks[linkCursor.current];
        if (url) openDescriptionLink(url);
      } else play();
      return;
    }
    const quick: Record<string, View> = {
      "1": { kind: "inbox" },
      "2": { kind: "later" },
      "3": { kind: "watched" },
      "4": { kind: "all" },
      "5": { kind: "liked" },
      "6": { kind: "history" },
      "7": { kind: "downloads" },
    };
    if (quick[key]) {
      activate(quick[key]);
      return;
    }
    if (key === "y" && !shifted) {
      if (!selected) {
        setStatus("Select a video to copy its URL.");
        return;
      }
      if (!onCopyUrl) {
        setStatus("Clipboard unavailable in this renderer.");
        return;
      }
      const url = videoUrl(selected);
      runJob("Copying video URL…", (signal) => onCopyUrl(url, signal));
      return;
    }
    if (key === "y" && shifted) {
      if (remoteCursor.current) {
        setStatus("Save search results first; Shift-Y resolves missing metadata in a local view.");
        return;
      }
      const target =
        focusCursor.current === "sidebar"
          ? entries[sidebarCursor.current]?.view
          : viewCursor.current;
      if (!target) {
        setStatus("Open Watch Later, a playlist, or Library first, then press Shift-Y.");
        return;
      }
      runJob("Resolving missing titles/creators; counts only. Esc cancels…", async (signal) => {
        const result = await indexMetadata({
          current: () => store.current,
          commit,
          view: target,
          filter,
          config: thumbnailConfig,
          directory,
          signal,
          progress: (p) => {
            if (!closing.current) {
              setStatus(
                `Metadata ${p.resolved}/${p.total} resolved · ${p.failed} failed · ${p.remaining} remaining · Esc cancels`,
              );
              repaintThumbnails((v) => v + 1);
            }
          },
        });
        return `${result.resolved} resolved · ${result.failed} failed · ${result.imagesFailed} image failures · ${result.remaining} remaining${result.stopped ? " · stopped after failure; m retries selected" : result.remaining ? " · Shift-Y continues next batch" : " · done"}`;
      });
      return;
    }
    if (key === "r" && remoteCursor.current && channelPage && !shifted) {
      openChannel(channelPage.channel, channelPage.feed, true);
      return;
    }
    if (key === "r" && remoteCursor.current && focusCursor.current !== "sidebar" && !shifted) {
      setStatus("Search does not subscribe creators. Select a library creator to refresh.");
      return;
    }
    if (key === "r") {
      refresh(Boolean(shifted));
      return;
    }
    if (key === "x") {
      void stopPlayer().then(() => setStatus("Player stopped; watched state kept."));
      return;
    }
    if (key === "a") {
      play(true);
      return;
    }
    if (["s", "w", "d", "backspace"].includes(key) && selected) {
      if (key === "d" || key === "backspace") {
        const currentView = viewCursor.current;
        if (currentView.kind === "later" && selected.later)
          askConfirmation({ kind: "remove-saved", id: selected.id, title: selected.title });
        else if (currentView.kind === "playlist")
          askConfirmation({
            kind: "remove-playlist",
            id: selected.id,
            title: selected.title,
            playlist: currentView.name,
          });
        else if (currentView.kind === "liked" && selected.liked)
          askConfirmation({ kind: "unlike", id: selected.id, title: selected.title });
        else if (currentView.kind === "watched")
          askConfirmation({ kind: "clear-viewed", id: selected.id, title: selected.title });
        else if (currentView.kind === "history")
          askConfirmation({ kind: "clear-visits", id: selected.id, title: selected.title });
        else if (currentView.kind === "downloads")
          askConfirmation({ kind: "delete-download", id: selected.id, title: selected.title });
        else if (currentView.kind === "dismissed") {
          commit((current) => ({
            ...current,
            videos: current.videos.map((video) =>
              video.id === selected.id ? { ...video, dismissed: false } : video,
            ),
          }));
          setStatus(`Restored: ${clean(selected.title, 500)}`);
        } else askConfirmation({ kind: "dismiss", id: selected.id, title: selected.title });
        return;
      }
      try {
        const field = key === "s" ? "later" : "watched";
        commit((current) => {
          const retained = retainVideo(current, selected);
          return {
            ...retained,
            videos: retained.videos.map((video) =>
              video.id === selected.id ? { ...video, [field]: !video[field] } : video,
            ),
          };
        });
        const enabled = store.current.videos.find((video) => video.id === selected.id)?.[field];
        const verb =
          field === "later"
            ? enabled
              ? "Saved to Watch Later"
              : "Removed from Watch Later"
            : field === "watched"
              ? enabled
                ? "Marked watched"
                : "Marked unwatched"
              : enabled
                ? "Dismissed"
                : "Restored";
        setStatus(`${verb}: ${clean(selected.title, 500)}`);
      } catch (error) {
        setStatus(message(error));
      }
      return;
    }
    if (key === "i" && shifted) {
      const next =
        thumbnailConfig.thumbnailMode === "off"
          ? "url"
          : thumbnailConfig.thumbnailMode === "url"
            ? "dearrow"
            : "off";
      setImageMode(next);
      setStatus(`Thumbnail source: ${next} (session only; config unchanged)`);
      return;
    }
    if (!selected) return;
    if (key === "b")
      runJob("Downloading selected media (Esc cancels)…", async (signal) => {
        const download = await downloadVideo(
          selected,
          config,
          directory,
          Boolean(shifted),
          signal,
          (percent) => {
            if (!closing.current)
              setStatus(`Downloading ${clean(selected.title, 100)} · ${percent} · Esc cancels`);
          },
        );
        signal.throwIfAborted();
        commit((current) => {
          const retained = retainVideo(current, selected);
          return {
            ...retained,
            videos: retained.videos.map((v) => (v.id === selected.id ? { ...v, download } : v)),
          };
        });
        return `Downloaded ${download.audio ? "audio" : "video"}; Enter uses the local file.`;
      });
    if (key === "m")
      runJob("Loading selected-video details…", async (signal) => {
        const result = await fetchVideoDetails(selected, config, signal, Boolean(shifted));
        signal.throwIfAborted();
        if (!result.cached) {
          if (store.current.videos.some((video) => video.id === selected.id))
            commit((current) => mergeVideoDetails(current, result.video));
          setResults((current) =>
            current.map((video) => (video.id === selected.id ? result.video : video)),
          );
        }
        return result.cached
          ? "Details already cached (24h). Shift-M forces an update."
          : "Selected-video details updated (temporary unless retained in library).";
      });
    if (key === "c")
      runJob(
        "Fetching bounded comment sample…",
        async (signal) =>
          `Comments saved: ${await exportComments(selected, config, `${directory}/comments`, signal)}`,
      );
    if (key === "i" && thumbnailJob.current) {
      setStatus("Thumbnail is loading; Esc cancels it.");
      return;
    }
    if (key === "i")
      runJob("Fetching selected thumbnail explicitly…", async (signal) => {
        await fetchThumbnail(selected, thumbnailConfig, directory, signal, true);
        setImageVersion((version) => version + 1);
        return "Thumbnail cached. Native renderer will show it or report a decode error.";
      });
  });

  if (width < 50 || height < 16) return <SmallTerminal width={width} height={height} />;
  if (draft)
    return (
      <box
        width={width}
        height={height}
        flexDirection="column"
        backgroundColor={colors.background}
        padding={1}
      >
        <Line fg={colors.accent}>Draft notes · j/k scroll · Esc closes</Line>
        <scrollbox ref={helpScroll} flexGrow={1} focusable={false}>
          <text fg={colors.text} wrapMode="word">
            {draft}
          </text>
        </scrollbox>
      </box>
    );

  const sidebar = (
    <Pane
      onMouseScroll={(event) => {
        setFocus("sidebar");
        setSidebarIndex((index) =>
          Math.max(
            0,
            Math.min(entries.length - 1, index + (event.scroll?.direction === "up" ? -1 : 1)),
          ),
        );
      }}
      title={sidebarFilter ? `Library · ${sidebarFilter}` : "Library"}
      width={wide || paired ? sidebarWidth : width}
      height={listHeight}
      active={focus === "sidebar"}
    >
      {entries.length === 0 && <EmptyState lines={["No sidebar matches.", "Esc clears filter."]} />}
      {entries.slice(sidebarStart, sidebarStart + sidebarCapacity).map((entry, offset) => {
        const active = sidebarStart + offset === sidebarIndex;
        return (
          <box
            key={entry.group ?? JSON.stringify(entry.view)}
            id={`sidebar-row-${sidebarStart + offset}`}
            height={1}
            flexShrink={0}
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              setThumbnailBrowsing(true);
              setSidebarIndex(sidebarStart + offset);
              if (entry.group) {
                setFocus("sidebar");
                setExpanded((current) => ({ ...current, [entry.group!]: !current[entry.group!] }));
              } else if (entry.view) activate(entry.view);
            }}
          >
            <Line
              width={(wide || paired ? sidebarWidth : width) - 2}
              bg={active ? colors.panelActive : colors.background}
              fg={active ? colors.accent : entry.group ? colors.muted : colors.text}
              bold={active}
            >{`${active ? "▎" : " "} ${clean(entry.label, 200)}`}</Line>
          </box>
        );
      })}
    </Pane>
  );
  const emptyLines = remote
    ? ["No search results on this page.", "f: new query · o: open URL · 1–4: library"]
    : filter
      ? ["No local matches. Esc clears filter.", "Try a shorter title or creator name."]
      : view.kind === "later"
        ? ["Watch Later is empty.", "Press s on a video to save it here."]
        : view.kind === "history"
          ? ["No imported visits.", "Takeout history needs JSON and --history when importing."]
          : view.kind === "watched"
            ? ["No viewed items yet.", "Imported visits or videos marked with w appear here."]
            : ["Nothing cached here.", "Choose a creator + r, Shift-R for all, or f to search."];
  const list = (
    <Pane
      onMouseScroll={(event) => {
        setThumbnailBrowsing(true);
        setFocus("videos");
        setVideoIndex((index) =>
          Math.max(
            0,
            Math.min(videos.length - 1, index + (event.scroll?.direction === "up" ? -1 : 1)),
          ),
        );
      }}
      title={`${remote ? remoteTitle : (viewEntries(library, { creators: true, playlists: true, archive: true }).find((entry) => JSON.stringify(entry.view) === JSON.stringify(view))?.label ?? "Videos")} · ${videos.length}${!remote && filter && width < 76 ? ` · / ${clean(filter, 100)}` : ""}`}
      width={listWidth}
      height={listHeight}
      active={focus === "videos"}
    >
      {remote && channelPage && (
        <box height={1} flexShrink={0} flexDirection="row">
          {(["videos", "shorts"] as const).map((feed) => (
            <box
              key={feed}
              id={`channel-tab-${feed}`}
              width={12}
              backgroundColor={channelPage.feed === feed ? colors.panel : colors.background}
              onMouseDown={(event) => {
                if (event.button === 0) openChannel(channelPage.channel, feed);
              }}
            >
              <text fg={channelPage.feed === feed ? colors.accent : colors.muted}>
                {feed === "videos" ? " Videos " : " Shorts "}
              </text>
            </box>
          ))}
        </box>
      )}
      {videos.length === 0 ? (
        <EmptyState lines={emptyLines} />
      ) : (
        videos.slice(videoStart, videoStart + videoCapacity).map((video, offset) => {
          const active = videoStart + offset === videoIndex;
          if (visualSearch)
            return (
              <SearchRow
                key={video.id}
                video={video}
                active={active}
                config={thumbnailConfig}
                showThumbnail={showThumbnails}
                directory={directory}
                version={imageVersion}
                marked={marked.has(video.id)}
                error={thumbnailErrors[video.id]}
                onSelect={() => {
                  setThumbnailBrowsing(true);
                  setVideoIndex(videoStart + offset);
                  setFocus("videos");
                }}
              />
            );
          return (
            <box
              key={video.id}
              id={`local-video-${video.id}`}
              onMouseDown={(event) => {
                if (event.button === 0) {
                  setThumbnailBrowsing(true);
                  setVideoIndex(videoStart + offset);
                  setFocus("videos");
                }
              }}
              height={3}
              flexShrink={0}
              flexDirection="column"
              backgroundColor={active ? colors.panel : colors.background}
            >
              <Line
                fg={active ? colors.accent : infoColors.title}
                bold
              >{`${marked.has(video.id) ? "✓" : active ? "▎" : "·"} ${clean(video.title, 500)}${marked.has(video.id) ? " [selected]" : ""}`}</Line>
              <VideoMeta video={video} indent />
            </box>
          );
        })
      )}
    </Pane>
  );
  const detailHeight = bodyHeight;
  const details = (
    <Pane
      title="Preview"
      width={wide ? detailWidth : width}
      height={detailHeight}
      active={focus === "details"}
    >
      <Detail
        active={focus === "details"}
        video={selected}
        width={(wide ? detailWidth : width) - 2}
        height={detailHeight - 2}
        config={thumbnailConfig}
        showThumbnail={showThumbnails}
        directory={directory}
        imageVersion={imageVersion}
        scrollRef={description}
        linkIndex={linkIndex}
        onLinkSelect={(index) => {
          setFocus("details");
          setLinkIndex(index);
        }}
        onLinkOpen={openDescriptionLink}
        thumbnailStatus={
          thumbnailStatus?.id === selected?.id ? (thumbnailStatus?.text ?? null) : null
        }
      />
    </Pane>
  );
  const editing = inputMode || editingFilter;
  const primary: [string, string] | null = editing
    ? ["Enter", editingFilter ? "keep" : "submit"]
    : busy
      ? ["Esc", "cancel"]
      : focus === "sidebar"
        ? ["Enter", "open"]
        : !selected
          ? null
          : focus === "details"
            ? ["↑↓", "scroll"]
            : ["Enter", "play"];
  const essential: [string, string][] = editing
    ? [["Esc", editingFilter ? "clear" : "close"]]
    : [
        ["?", "help"],
        ["q", "quit"],
      ];
  const secondary: [string, string][] = editing
    ? []
    : [
        ["Tab", "pane"],
        ["/", "filter"],
        ...(remote && searchCursor.current?.hasMore ? [["n", "more"] as [string, string]] : []),
        ["Ctrl-F", "search"],
        ...(focus === "videos" && selected ? [["s", "save"] as [string, string]] : []),
      ];

  const hintWidth = ([key, label]: [string, string]) =>
    Bun.stringWidth(key) + Bun.stringWidth(label) + 5;
  const hints: [string, string][] = primary ? [primary] : [];
  let remaining = width - 2 - [...hints, ...essential].reduce((n, item) => n + hintWidth(item), 0);
  for (const hint of secondary)
    if (hints.length < 4 && hintWidth(hint) <= remaining) {
      hints.push(hint);
      remaining -= hintWidth(hint);
    }
  hints.push(...essential);
  const queue = notes.queue;
  const noteSummary = queue?.jobs.length
    ? `Notes ${(
        [
          ["pending", "queued"],
          ["running", "active"],
          ["done", "saved"],
          ["failed", "failed"],
        ] as const
      )
        .flatMap(([state, label]) => {
          const count = queue.jobs.filter((entry) => entry.state === state).length;
          return count ? [`${count} ${label}`] : [];
        })
        .join(
          " · ",
        )}${queue.paused && queue.jobs.some((entry) => entry.state === "pending" || entry.state === "running") ? " · J resume" : ""}`
    : "";
  const queueError = notes.error || queue?.error;
  const statusText = confirmation
    ? confirmation.kind === "unsubscribe"
      ? `Unfollow ${clean(confirmation.name, 200)}? Saved/cached videos stay · Enter confirm · Esc cancel`
      : confirmation.kind === "remove-saved"
        ? `Remove “${clean(confirmation.title, 200)}” from Watch Later? Enter confirm · Esc cancel`
        : confirmation.kind === "remove-playlist"
          ? `Remove “${clean(confirmation.title, 200)}” from ${clean(confirmation.playlist, 100)}? Enter confirm · Esc cancel`
          : confirmation.kind === "unlike"
            ? `Remove “${clean(confirmation.title, 200)}” from Liked? Enter confirm · Esc cancel`
            : confirmation.kind === "clear-viewed"
              ? `Clear watched/visit state for “${clean(confirmation.title, 200)}”? Enter confirm · Esc cancel`
              : confirmation.kind === "clear-visits"
                ? `Clear imported visits for “${clean(confirmation.title, 200)}”? Enter confirm · Esc cancel`
                : confirmation.kind === "delete-download"
                  ? `Delete this local download for “${clean(confirmation.title, 200)}”? Enter confirm · Esc cancel`
                  : `Dismiss “${clean(confirmation.title, 200)}” from Inbox? Enter confirm · Esc cancel`
    : queueError ||
      (status === "Local library · No refresh requested." ? "Offline · refresh is manual" : status);
  const summary = [marked.size ? `${marked.size} selected` : "", noteSummary]
    .filter(Boolean)
    .join(" · ");
  const summaryWidth = summary ? Math.min(Bun.stringWidth(summary), Math.floor(width * 0.55)) : 0;
  const statusWidth = Math.max(1, width - 2 - (summaryWidth ? summaryWidth + 3 : 0));
  const context = remote
    ? "Temporary preview"
    : focus === "sidebar" && sidebarFilter
      ? `Sidebar: ${sidebarFilter}`
      : filter
        ? `Filter: ${filter}`
        : "";
  return (
    <box width={width} height={height} flexDirection="column" backgroundColor={colors.background}>
      <box
        id="app-header"
        height={1}
        flexShrink={0}
        flexDirection="row"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={colors.black}
      >
        <text id="app-brand" fg={colors.red} attributes={TextAttributes.BOLD}>
          ytui
        </text>
        <box width={2} flexShrink={0} />
        {(
          [
            ["sidebar", "Library"],
            ["videos", "Videos"],
            ["details", "Details"],
          ] as const
        ).map(([target, label]) => (
          <box
            key={target}
            id={focus === target ? `active-pane-${target}` : `pane-tab-${target}`}
            height={1}
            flexShrink={0}
            backgroundColor={focus === target ? colors.panel : colors.black}
            onMouseDown={(event) => {
              if (event.button === 0) setFocus(target);
            }}
          >
            <text
              fg={focus === target ? colors.accent : colors.subtle}
              wrapMode="none"
            >{` ${label} `}</text>
          </box>
        ))}
        <box flexGrow={1} minWidth={0} />
        {context && width >= 76 && (
          <Line width={Math.min(width - 40, Bun.stringWidth(context))} fg={colors.muted}>
            {context}
          </Line>
        )}
      </box>
      {inputMode ? (
        <input
          key={inputMode}
          focused
          placeholder={
            inputMode === "search"
              ? "Search YouTube · ↑/↓ history · Enter sends · Esc closes"
              : inputMode === "url"
                ? "Paste YouTube video URL · Enter opens · Esc closes"
                : inputMode === "manage"
                  ? "new/add/remove/delete/up/down NAME · rename OLD => NEW · subscribe/unsubscribe UC_ID"
                  : "Ask about selected transcript · Enter sends to configured model"
          }
          value={inputText}
          onInput={(value) => {
            setInputText(value);
            historyIndex.current = -1;
          }}
          onSubmit={(value) => submitInput(typeof value === "string" ? value : inputText)}
        />
      ) : editingFilter ? (
        <box height={1} flexShrink={0} flexDirection="row">
          <text fg={colors.accent}>
            {editingFilter === "sidebar" ? " Filter sidebar  " : " Filter videos   "}
          </text>
          <input
            flexGrow={1}
            key={editingFilter}
            focused
            placeholder={
              editingFilter === "sidebar"
                ? "Filter sidebar · creators and playlists · Enter keeps · Esc clears"
                : "Filter videos · titles and creators · Enter keeps · Esc clears"
            }
            value={editingFilter === "sidebar" ? sidebarFilter : filter}
            onInput={(value) => {
              if (editingFilter === "sidebar") {
                setSidebarFilter(value);
                setSidebarIndex(0);
              } else {
                setFilter(value);
                setVideoIndex(0);
              }
            }}
            onSubmit={() => setEditingFilter(null)}
          />
        </box>
      ) : null}
      {compactPreviewHeight > 0 && selected && (
        <>
          <CompactPreview
            video={selected}
            config={thumbnailConfig}
            showThumbnail={showThumbnails}
            directory={directory}
            version={imageVersion}
            width={width}
            height={compactPreviewHeight}
            status={thumbnailStatus?.id === selected.id ? thumbnailStatus.text : null}
            onExpand={() => setFocus("details")}
          />
          <box height={1} flexShrink={0} />
        </>
      )}
      <box height={listHeight} gap={wide || paired ? 1 : 0} flexDirection="row">
        {wide ? (
          <>
            {showSidebar && sidebar}
            {list}
            {details}
          </>
        ) : paired ? (
          <>
            {sidebar}
            {list}
          </>
        ) : focus === "details" ? (
          details
        ) : focus === "sidebar" ? (
          sidebar
        ) : (
          list
        )}
      </box>
      {showStatus && (
        <box
          id="app-status"
          height={1}
          flexShrink={0}
          flexDirection="row"
          paddingLeft={1}
          paddingRight={1}
        >
          <Line width={statusWidth} fg={queueError ? colors.red : colors.yellow}>
            {compactStatus(statusText, statusWidth)}
          </Line>
          {summaryWidth > 0 && (
            <>
              <box width={3} flexShrink={0} />
              <Line
                width={summaryWidth}
                fg={
                  queue?.jobs.some((entry) => entry.state === "failed")
                    ? colors.yellow
                    : colors.muted
                }
              >
                {compactStatus(summary, summaryWidth)}
              </Line>
            </>
          )}
        </box>
      )}
      <KeyHints items={hints} width={width} />
      {showHelp && (
        <HelpModal
          width={width}
          height={height}
          scrollRef={helpScroll}
          status={[status, queueError].filter(Boolean).join("\n\n")}
          diagnostics={helpDetails}
          query={helpQuery}
          searching={helpSearching}
          onQuery={setHelpQuery}
          onSubmit={() => setHelpSearching(false)}
        />
      )}
    </box>
  );
};
