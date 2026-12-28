# ytui usage reference

[Overview and installation](../README.md) · [Demo](DEMO.md) · [Roadmap](ROADMAP.md)

## Current OpenTUI behavior

- Loads your existing local `library.json`; opening the app never refreshes creators or fetches thumbnails.
- Library / video list / selected-video detail layout. Compact windows prioritize videos by default. Below 90 columns or 24 rows, the focused pane fills the body; h opens Library, l returns to Videos, and Tab reaches Details. Compact browsing keeps the selected thumbnail and title visible in a top preview using no more than a third of the screen, above the navigable list or sidebar. At 90–119 columns, Library and Videos share the remaining body side by side; Details expands separately with the cached thumbnail beside the text. At 120+ columns, all three panes are visible. Shrinking from a sidebar-focused layout surfaces videos automatically. A single-row header offers clickable Library/Videos/Details tabs; the footer shows a small set of complete keycap hints. Idle status is hidden; note counts and concise notices appear only when needed. Full file paths and diagnostics remain in `?` → `!`. Undersized windows show a centered resize card with the current and minimum dimensions.
- Inbox, Watch Later, Viewed/history, Liked, Library, Imported visits and Downloads; collapsed Creators/Playlists/Archive groups, and offline title/creator/state/duration/date filtering.
- The decision cycle is removed. Existing decision labels and notes are preserved in library exports, not silently deleted.
- Explicit creator and playlist management via `p`, bounded downloads, local-first playback and mpv resume, optional detached transcript/summary note jobs and Neovim handoff, and homelab feed export.
- Explicit YouTube search and pasted/CLI video URLs. Temporary results; play or save deliberately, without subscribing.
- Explicit lightweight creator/all-creators refresh, with up to three creators in parallel by default. Configured limits/timeouts; completed/active/new/existing counts, cancellation and per-creator durable commits.
- Local saved/watched/dismissed state. Refresh preserves user state, discovery timestamps, and existing detailed metadata omitted by a sparse response.
- mpv video/audio launch, visible failures, one tracked player, explicit stop, independent playback after TUI quit. Launch does not mark watched.
- Description, release date/duration, counts, and cached images where available. The source URL scrolls with the description; link controls appear only when Details is focused. Counts aren't rankings. Unknown fields stay unknown; approximate dates aren't presented as exact extraction evidence.
- Explicit English caption export and optional summarizer-script handoff; comment export with extractor/sample limits.
- Validated TOML, five theme presets and RGB overrides, private atomic library/export writes, and a single-writer lock.

**Management:** `p` opens a command prompt for creator follow/unfollow and playlist CRUD/membership/order (examples below). These are explicit commands, not a mouse/dialog editor.

## Keys (OpenTUI)

| Key | Action |
| --- | --- |
| `j/k`, arrows | Move in focused pane; scroll description in Details |
| `Tab` / `Shift-Tab` | Cycle Library → Videos → Details forward / backward |
| `h/l`, left/right | Focus Library / Videos |
| `Enter` | Expand/collapse a sidebar group, open a view, or play selected video |
| `Home/End` | First/last library item or video |
| `g / G` | Selected creator’s channel / Shorts |
| `1`–`7` | Inbox / Watch Later / Viewed + history / Library / Liked / Imported visits / Downloads |
| `/` | Filter the focused pane: sidebar creators/playlists, otherwise local video titles/creators |
| `Ctrl-F` | Enter a YouTube query; Enter explicitly searches. Up/Down recall past queries |
| `f` | Follow/unfollow the selected creator locally; Enter confirms unfollow |
| `o` | Paste a YouTube video URL; Enter opens a temporary preview |
| `n` | Request the next search page; no automatic loading |
| `Esc` | Close help/input, cancel active work, leave temporary results, or clear the local filter; otherwise keep selection |
| `r` | Refresh highlighted/current **creator** |
| `Shift-R` | Check all configured creators with bounded parallel lightweight discovery |
| `Shift-Y` | Resolve missing titles/creators/details and enabled thumbnails in the current local view (up to 50 per action) |
| `m` / `Shift-M` | Selected-video rich details (24h cache) / force fresh details |
| `s` | Toggle Watch Later |
| `p` | Playlist/creator command prompt; `u` is an alias for `f` |
| `b` / `Shift-B` | Download selected video / audio (explicit, one job at a time) |
| `Space` | Select / deselect videos for batch note actions (up to 100) |
| `z` / `t` | Queue detached summaries / transcript-only notes; safe to quit |
| `J` / `K` | Explicitly resume / pause the durable note queue |
| `e` / `V` | Open latest saved note in Neovim / optional TUI preview |
| `v` | Ask a transcript question; save the answer as a note |
| `w` | Toggle watched; never inferred merely from playback launch |
| `d` / `Backspace` | Remove from current view (save/playlist/like/history/download); Inbox dismisses, Archive restores; Enter confirms |
| `a` | Play audio only |
| `x` | Stop this app's player |
| `c` | Export a bounded comment sample |
| `y` | Copy the highlighted video’s canonical YouTube URL |
| `[` / `]` | Select previous / next link in Details; Enter opens it (mouse click also works) |
| `i` / `Shift-I` | Reload selected image / cycle off → YouTube → DeArrow for this session (config unchanged) |
| `?` | Centered shortcut modal; `/` searches keys/actions, `!` toggles status/error details |
| `q`, `Ctrl-C` | Quit, stop owned subprocesses, release lock; `q` closes help first |

An empty Inbox after migration is expected until you explicitly refresh. Migration brought your channel registrations and Watch Later, not their upload histories. `r` on a built-in view does not guess a creator from an unrelated selected video: highlight a creator or use `Shift-R`.

## Readability and links

Meaningful status notices use warm yellow; queue errors stay red. Opening Help temporarily hides native thumbnails so image-protocol graphics cannot cover the modal; closing Help restores them from cache without a fetch.

Frappé information colors distinguish **title** (bright text/bold), **creator** (teal), **released/relative date** (lavender), **duration** (peach), **saved/downloaded** (green), **watched/visits** (cyan), and **links** (blue/underlined). Unknown metadata stays subdued. Panels have spaced gutters, a quiet header, and contextual key hints. Selection uses a softer surface and accent marker. The preview places a large thumbnail above a two-line title and separated description; compact layouts scroll secondary metadata to preserve description and link controls.

Description URLs are selectable and clickable. Hover or keyboard selection highlights a link; `[` / `]` moves among description links and the video URL, scrolling the selected link into view. Enter opens the selected link when Details is focused; Esc clears the selection. Drag selects text without activating the link. Use your terminal's copy shortcut for selected text; modified-click/selection behavior depends on the terminal.

- YouTube video links open a cached or fetched preview **inside ytui**, without autoplay.
- YouTube creator and playlist links open finite temporary previews, without auto-follow/save. Playlists show up to 20 entries; creator previews use the configured recent-upload limit. YouTube search links open explicit search results.
- Unsupported YouTube routes report an error rather than silently opening a browser or enabling a recommendation feed.
- Other HTTP(S) links open in the system browser only after explicit click/Enter. External links also carry native terminal hyperlinks where supported. Internal YouTube links intentionally do not carry native external hyperlinks; terminal-level automatic URL detection can still override modified clicks.
- Credentials, control characters and non-web schemes such as shell/file/javascript are rejected. No link is activated just by displaying a description.

## Search and video links

Thumbnail search rows use four lines rather than six, with a compact image, two-line native-wrapped title, creator, and date/duration metadata. Pagination and visible-thumbnail loading use the same row height.

Successful queries are kept in a local, bounded history (`search-history.json`, newest first, up to 100). In the search box, Up/Down recall past queries; typing filters the history by substring first, then recency. History is separate from the library and is never sent anywhere except the explicit search itself.

`Ctrl-F` opens remote search; typing alone never sends a request. Enter fetches up to 20 results in **YouTube's order**, not chronological or app-personalized order. `n` explicitly replaces the page with the next 20, up to five pages (100 results); refine the query beyond that. Empty/error/cancel states never clear your library or silently try another service. Results missing valid video/creator identity are skipped and counted; unknown dates/durations stay unknown.

`o` opens a pasted watch, youtu.be, Shorts, live, or embed video URL. You can also launch directly:

```sh
./target/release/ytui-opentui 'https://www.youtube.com/watch?v=VIDEO_ID_HERE'
# Or your installed new build: ytui 'https://youtu.be/VIDEO_ID_HERE'
```

These explicit actions contact YouTube through anonymous yt-dlp. URL parameters such as playlists/tracking are discarded; opening a URL previews only that video, with no automatic playback. Search is not algorithm-free: YouTube controls result selection/order.

Search/URL results remain temporary: Enter plays, `a` plays audio, `s` saves to Watch Later. Explicit `w` also retains that video's local state. `d` only changes retained records; it does not save a new temporary result. Visible search rows display inline thumbnails, loading as you navigate. A large selected-video detail remains available with Tab; metadata, captions and comments remain explicit actions. Nothing subscribes its creator; unsubscribed videos never enter Inbox. `1`–`4` or a sidebar view returns to the library; `/` searches cached titles/creators only. Unretained results disappear on the next successful query/URL or exit. Only explicit save/state/download/playlist-membership actions retain a temporary result; new playlists and following a creator do not silently save it.

Fixture and compiled-binary PTY verification is offline; live YouTube search availability/ranking is not verified.

## Configuration and data

- Config: `$XDG_CONFIG_HOME/ytui/config.toml`, otherwise `~/.config/ytui/config.toml`.
- Data: `$XDG_DATA_HOME/ytui/library.json`, otherwise `~/.local/share/ytui/library.json`.
- `library.lock`: OS writer lock. Do not remove it to bypass an active writer.
- Captions: `transcripts/<video-id>.txt` beneath the data directory.
- Notes: `~/Documents/org/yt-notes/` (or root-level `notes_directory` override).
- Durable note queue: `note-queue.json` in the data directory.
- Legacy script stdout: `transcripts/<video-id>-summary.txt`, if nonempty.
- Comments: `comments/<video-id>-comments.txt`.
- Thumbnails: `thumbnails/<video-id>-<mode>.img`.

Frappé remains the default, now with Frappé red (`#e78284`) accents and a stronger surface selection while keeping the dark Frappé surfaces. Explicit `[colors]` overrides still take precedence. No config file is required. See [config.example.toml](../config.example.toml); don't overwrite an existing user config merely to change a setting.

```toml
theme = "catppuccin-frappe"
metadata = "rich"             # single-creator r resolves at most one video's details; fast skips this
videos_per_creator = 15        # 1–50 recent uploads checked per creator
refresh_concurrency = 3        # 1–4 creator checks in parallel (OpenTUI)
timeout_seconds = 90           # 5–300 per command
comments_limit = 100           # 1–500; also passed to extractor
thumbnail_mode = "off"        # off, url, dearrow
image_protocol = "auto"       # auto, kitty, sixel, halfblocks/blocks
# transcript_script = "/absolute/path/to/summarize-transcript"
```

Other presets: `catppuccin-mocha`, `catppuccin-latte`, `tokyo-night`, `gruvbox`. `[colors]` accepts six-digit RGB overrides for background, panel, text, muted, accent, green, warning, and border. Config is validated/read at startup, not live-reloaded. Existing legacy `iterm2` settings render using blocks here; OpenTUI doesn't provide a native iTerm2 image protocol in this version.

`yt_dlp`, `mpv`, and `curl` accept executable names/paths, not shell command strings. The tools are invoked with explicit argv and ignore implicit tool config. A custom yt-dlp path is also passed to mpv's hook.

### Refresh speed, incrementality and output limits

Search, channel, and linked-playlist discovery ask yt-dlp for lightweight provider-relative dates without per-video extraction. Available timestamps, release/event times, and strict upload-day fields are retained; relative/date-only values are not presented as recovered exact upload times. `published_source` is optional in the shared library; legacy records remain valid, and coarser refreshes cannot overwrite a better-quality cached date. Unknown remains unknown. Existing cached/imported records require an explicit refresh or metadata action; `Shift-M` forces per-video details past a fresh cache.

`Shift-R` now always uses flat-playlist discovery: it does **not** individually resolve descriptions, formats, subtitle inventories or signed stream URLs for every upload. A bounded pool checks three creators concurrently by default (`refresh_concurrency = 1` restores serial checks). Results are saved per creator as they arrive; progress distinguishes completed/active creators and new/existing video IDs.

This is **not an HTTP delta/ETag sync**. Every explicit check still scans the configured recent upload window for each creator. Existing IDs are merged without duplicates; details, discovery times and user state are preserved. It is not a full-history crawler, and uploads beyond that finite window can be missed if you don't refresh for a long period.

For rich details, select a video and press `m`. Only that video's needed fields are printed—not the format/stream lists—and successful results are cached in the library for 24 hours. `Shift-M` forces an update (useful for live view/like counts). With `metadata = "rich"`, a **single-creator** `r` additionally hydrates at most one selected/first video after the upload list is already saved. Bulk `Shift-R` never adds that detail fanout; `metadata = "fast"` disables the single-video follow-up, not the manual `m` action.

The 16 MiB command-output cap remains. An oversized result is rejected before commit; earlier successful creator updates stay saved. First failure/cancel stops queued work and cancels/reaps the other workers. No automatic retry through another provider occurs. Parallelism is deliberately small to avoid hammering YouTube; no live-service timing guarantee is made.

### Thumbnails

The UI removes only conservatively detected standard YouTube padding: known public-cache 480×360 images with fixed dark bands are presented as their center 480×270. JPEG edge bleed is tolerated; ambiguous/all-black frames, full-frame 4:3, other dimensions and true DeArrow images remain unchanged. This is not arbitrary auto-crop/zoom: content aspect is preserved with fit, raw cache bytes are not rewritten, and old caches improve offline. Local presentation is byte-bounded/cancellable and releases native handles when hidden, replaced, or unmounted.

Startup is cache-only, **even with thumbnails enabled**. After keyboard navigation or a mouse click, the selected local video's missing thumbnail loads after a short debounce. Submitted search/URL results also fetch visible-row thumbnails in one serialized, cancellable worker. Cache reuse, bounded size/time, fixed HTTPS endpoints and no redirects apply. `i` forces retry; `thumbnail_mode = "off"` disables images. `url` uses YouTube; `dearrow` prefers DeArrow, with a separately cached YouTube fallback only for a successful empty response. Network/access failures surface without switching services. No thumbnail interaction automatically saves a video or plays it.

DeArrow uses the [documented thumbnail endpoint](https://wiki.sponsor.ajay.app/w/API_Docs/DeArrow) (`dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=…`). A successful empty/no-content response permits the explicitly approved standard YouTube image fallback; access/network errors do not. Live DeArrow availability is **not verified**. Fetch failures and native decoding errors are shown; a configured flag is not proof that a third-party service is available. Image sizing/protocol behavior still needs review in your actual terminal.

### Transcripts and scripts

Press `t` to queue transcript-only Org notes for the highlighted/Space-selected videos. Missing transcripts fetch English creator/auto captions in a bounded worker; source cue timestamps are retained for newly fetched note transcripts. Older cached plain transcripts remain plain—missing times are not invented. Empty/failed requests never fabricate captions or trigger ASR/cloud fallback.

Primary note jobs do **not** execute `transcript_script`. The optional user-chosen script is used only by the explicit caption-export workflow and can send data elsewhere; it is not a sandbox. The model workflow below uses its explicitly configured endpoint instead.

### Comments

Press `c`. The extractor receives the configured max comment count and YouTube top order. Exports preserve multiline bodies and state that this is a sample, not a representative consensus. No comments are fetched during creator refresh/startup.

## One-way Google Takeout import

1. Open [Google Takeout](https://takeout.google.com/) and **Deselect all**.
2. Select **YouTube and YouTube Music**. Include subscriptions, playlists (Watch Later/likes where available), and history; omit uploaded videos to keep the archive small. Choose JSON history in the format options if offered (HTML history is not imported).
3. Create a one-time ZIP export, download it when ready, and extract it locally. Keep the original archive unchanged.

Close the TUI. Point the **new primary binary** at the extracted folder (not the ZIP):

```sh
./target/release/ytui-opentui --import-takeout /absolute/path/to/Takeout --history
# Preview prints counts, warnings, source files and a confirmation token. Nothing is saved.
./target/release/ytui-opentui --import-takeout /absolute/path/to/Takeout --history --apply TOKEN
```

`--history` is optional. Both runs must use the same choice; the token binds the current library and proposed result. The confirmed run saves an exact private library backup before committing. Use `--data-dir /absolute/data/path` or `--config /absolute/config.toml` to override XDG defaults. All CLI actions honor the shared writer lock. No cookies or account access are used.

- Subscriptions CSV becomes explicitly followed creators. English headers are supported; unsupported/localized headers fail visibly rather than guessing.
- Playlist `Video ID,Time Added` tables and older combined metadata/video tables are supported, including `NAME-videos.csv` and paired metadata titles. Playlist order is retained; repeated imports append only missing memberships, preserving existing order.
- Watch Later sets saved state for newly imported videos. Existing local saved/watched/dismissed choices are not reset on reimport.
- Likes get a separate `liked` flag and local playlist—not Watch Later. JSON watch history records deduplicated visit times, **not completion**. HTML history is reported unsupported; select JSON in Takeout.
- Missing creators stay unknown (`channel_id = ""`), never a fabricated UC identity. Imported-only videos do not subscribe creators or enter Inbox. Press `m` explicitly to resolve sparse details by video ID; bulk metadata fetching is not implied.
- Malformed recognized files fail before commit; skipped invalid/unavailable rows are counted. No sources or Google account data are modified. This OpenTUI CLI is the supported Takeout importer.

Formats are fixture-tested, not yet verified against your own Takeout archive. Original Takeout files remain authoritative for recovering unavailable/missing data. Older imports made by earlier builds are not silently rewritten.

## Resolving ID-only imports (titles, creators and images)

Takeout playlist files often contain only IDs and time-added values; import alone does not fetch YouTube metadata. Unknown titles/creators do not mean IDs were lost. Start the current build (`task run`), open Watch Later (`2`) or a playlist and press **`Shift-Y`**. Use `4` then `Shift-Y` to work through the full local Library explicitly.

This is a separate opt-in indexing job—not channel refresh. It processes up to 50 missing-detail items with two bounded workers, projects only needed fields and optionally caches images from the configured source. Successful entries persist immediately; saved/watched/liked/history/playlist state and unknown extension fields remain intact. The selected video remains anchored while newly discovered dates change ordering. Esc cancels and reaps; repeat `Shift-Y` for the next batch. First metadata failure stops queued work and preserves earlier successes. Failed entries are deferred for 24 hours to avoid retry loops; select one and use `m` / Shift-M to retry/show its error. Image failures do not discard successful metadata. No automatic model, proxy or account fallback occurs.

No AI model is used. Requests go to YouTube and the configured image provider; the CLI prints aggregate counts only, not personal IDs/titles. I have not inspected or run this against the user's actual library.

```sh
# Optional noninteractive form: close the TUI first.
./target/release/ytui-opentui --index-metadata later --limit 50
# Other scopes: all, history, watched, liked, downloads, or 'playlist:NAME'
```

**History missing?** `3` now includes exported visits, and `6` isolates them. If those are empty, verify that JSON history was selected in Takeout and `--history` was passed in both preview and confirmed import. The importer does not invent visits or infer completion. No reimport is needed merely to resolve titles.

**Library** is all locally imported/saved/cached videos, not a recommendation feed. `d` removes the selected item from the active view with confirmation: Watch Later, playlist, Liked, Viewed/history, Imported visits, or Downloads. In Inbox/Library/creator views it dismisses the item from Inbox without deleting its local record; in Dismissed it restores it. Deleting a download removes only ytui's verified local download. `u` follows/unfollows the selected creator locally; unfollowing keeps saved and cached videos.

## Library management and filters

Press `p`, type a command, Enter. Names can contain spaces:

```text
new Art
add Art                 # add selected video (retains a temporary result explicitly)
remove Art
up Art                  # reorder selected member; down Art also works
rename Art => Drawing
delete Drawing          # removes local playlist only, never its videos
subscribe https://www.youtube.com/@chosen_creator
subscribe UC0000000000000000000001
unsubscribe UC0000000000000000000001
```

`f` (or `u`) toggles following the selected video's known creator without refreshing; unfollowing asks for confirmation. A creator URL resolves only the chosen identity with flat extraction; no bulk uploads are merged until explicit refresh. Unfollowing keeps saved videos/playlists. Delete/unsubscribe commands require typing the exact name/ID; there is no bulk undo yet.

With Library focused, `/` filters sidebar names, including creators/playlists inside collapsed groups. Enter keeps the filter; Esc clears it. Sidebar and video filters are independent.

With Videos or Preview focused, `/` accepts plain title/creator text plus filters:

```text
saved:true watched:false duration:<20m
after:2025-01-01 creator:workshop
liked:true downloaded:true
```

Unknown duration/date does not satisfy a numeric/date filter. Viewed/history (`3`) combines manually marked items and imported visits, without changing completion flags. Imported visits (`6`) shows just exported history. Both sort by visit time where present. `w` still explicitly controls the manual flag.

## Streaming, downloads and resume

Enter streams by default, or plays a recorded complete local download. `a` uses audio-only playback. `b` downloads video; `Shift-B` downloads an audio stream without transcoding. Download format selection may need ffmpeg for merging; failures surface without installing tools or switching providers. Limits: one explicit job at a time, 30 minutes, 2 GiB/file, 20 GiB aggregate download budget, 3 GiB free-space prerequisite. Progress is shown when the extractor reports it; Esc cancels and cleans staging. Child process groups are killed/reaped, including helper processes. There is no auto-filled queue or automatic download/retry.

Completed media is private under `downloads/VIDEO_ID/media.EXT`, with a manifest. A failed library commit can be recovered by repeating the explicit download action; existing unrelated directories are never overwritten. Missing/changed local media gives an error, not a silent streaming fallback. One artifact per video is stored; audio-only playback also works from a video download.

mpv owns actual resume state under `resume/`, with graceful explicit stop and a kill deadline; TUI quit leaves playback running. Launch never marks watched, and we do not infer completion. Stream and local-file resume positions are separate; no IPC/live position display or cross-device progress sync is claimed.

```sh
./target/release/ytui-opentui --download VIDEO_ID [--audio]
./target/release/ytui-opentui --delete-download VIDEO_ID --apply VIDEO_ID
./target/release/ytui-opentui --export-library /new/path/library.json
```

Deletion only touches the matching app-owned download and preserves library state. Exports refuse to overwrite an existing destination.

## Optional local-model extraction

No model is installed, downloaded, or contacted at startup. Configure an existing OpenAI-compatible local server explicitly:

```toml
[ai]
endpoint = "http://127.0.0.1:1234/v1"
model = "your-installed-model"
# allow_remote = true   # explicit opt-in; only if you intend to transmit transcripts
```

`z` queues summaries; `t` queues transcript-only notes. Space selects up to 100 videos for either action, including temporary search results, without saving or following them. With no selection, the action uses the highlighted video. A short-lived detached CLI worker runs one queued job at a time, independently of the TUI. Quitting ytui or closing its terminal does not cancel queued notes. The worker exits when the queue is drained; there is no permanent daemon. `v` asks a transcript question and saves its answer as a foreground action; quitting cancels that question. Cached transcripts are reused; missing English captions are fetched explicitly. Missing captions remain an error, not invented text or automatic ASR. Note jobs never run the configured transcript script.

The status line shows queued/active/saved/failed counts. `K` explicitly pauses and aborts queued work; `J` resumes it. Quitting only disconnects the TUI; an already-authorized worker keeps running. Reopening observes that worker without launching another. After a pause or interrupted worker, **nothing restarts automatically**: press J after reviewing the pending count. Sleep suspends execution; reboot/logout survival is not guaranteed, and there is no automatic restart service. Queue limit: 500 entries; old successful history is pruned first. A batch is committed before work starts; duplicate pending/running actions are skipped. Terminal failures don't block unrelated queued videos; persistence errors stop the queue. New jobs won't implicitly restart a recovered paused queue.

```sh
# Queue and detach; returns without waiting for inference:
./target/release/ytui-opentui --enqueue-summary VIDEO_ID
./target/release/ytui-opentui --enqueue-transcript VIDEO_ID
./target/release/ytui-opentui --notes-status
./target/release/ytui-opentui --notes-pause
./target/release/ytui-opentui --notes-resume
# Synchronous one-off actions (wait for the note path):
./target/release/ytui-opentui --summarize VIDEO_ID
./target/release/ytui-opentui --ask VIDEO_ID --question 'What concrete prompts are provided?'
```

Notes are private Org text files in **`~/Documents/org/yt-notes/`**, named `Creator — Video title — VIDEO_ID.org`. They include the original link, creator, date/model, generation status, summary (when available) and full numbered transcript (source cue times when available). Existing files and user edits are **never overwritten**; reruns get a unique suffix. Failed/cancelled summaries preserve a transcript note with status, not rejected model output. No auto-opening or focus stealing: `e` explicitly opens the latest saved queue note in Neovim (returning to ytui when the editor closes); `V` is an optional TUI preview. Override the directory with a root-level `notes_directory = "/absolute/path"` before any TOML table.

Note commands use atomic library snapshots without acquiring the session writer lock; the worker never mutates the library. A separate queue lock protects brief state updates, and a worker lock prevents two queued executors from running together. Direct synchronous `--summarize`/`--ask` actions are independent of that queue. `--notes-worker` runs an already-authorized, unpaused queue in the foreground for troubleshooting. Pending batches are bound to their submitting config file path; a different `--config` cannot silently change their endpoint or note destination. Finish or resume them with the original config. Config-file edits apply to subsequent jobs.

Source is untrusted data; the model has no tools or access to your org files. Invalid citation line numbers are rejected; valid references do not prove factual correctness. Summaries are drafts for review, not auto-created tasks. Transcripts are limited to 120k characters and summarized in bounded excerpts; this is not a semantic index or ASR. No live model-quality claim is made.

Queue schema 1 is read without modification and migrates on an explicit action. Close older ytui binaries before upgrading; they do not participate in the new queue locks. A crash between publishing a note and recording completion can leave an extra note on explicit retry, but never overwrite one. Graceful worker interruption cancels/reaps its tools; forcibly killing the worker cannot guarantee cleanup of already-running external tools.

## Homelab handoff

Put selected downloads on your server using your own authenticated transfer. Jellyfin can use the downloaded-media folder as a library. For a feed:

```sh
./target/release/ytui-opentui --export-feed https://your-server.example/ytui/
```

This writes `podcast.xml` with enclosures for completed local downloads only. You must serve `/ytui/podcast.xml` and `/ytui/downloads/...` at that URL, through your own authenticated/private server. **Do not serve the entire ytui data directory** (library, transcripts, model drafts and history are private). Prefer audio downloads for podcast clients; video enclosures depend on client support. No web server, Jellyfin configuration, remote login, discovery, or progress synchronization is installed or performed. The URL is not contacted during export.

## One-time legacy migration

Already migrated user libraries don't need this on every launch:

```sh
task migrate
# Or:
cargo run --bin ytui-legacy-import -- --legacy-dir /path/to/legacy/config
```

The standalone migration utility reads `subscriptions.tsv` and `watch-later.tsv` into the JSON library, validates IDs, ignores old ANSI display columns, and leaves source files untouched. Seconds and clock-formatted durations are accepted. Missing/error sources are not reported as successful imports. No network refresh is part of migration. JSON becomes the source of truth; editing TSVs afterward does not continuously sync them.

## Verify

```sh
task verify
```

This runs OpenTUI tests, TypeScript checks, migration-utility tests, strict Clippy, builds, and the OpenTUI compiled-binary PTY suites. Individual tasks:

```sh
task opentui:test
task opentui:typecheck
task opentui:smoke
task doctor
```

Tests use isolated libraries and fake downloader/player/curl/scripts; they don't fetch/play real videos or invoke a real model. Native rendered-frame tests assert the final visible highlight, not merely that a repaint happened. PTY tests check persistence, refresh, player failures, exports, cancellation/reaping, and terminal restoration. LSP diagnostics complement—not replace—the compiler/tests.

## Boundaries

No Google account/sync, ASR, caption-language picker, playback IPC/live progress, undo, indexed large-library storage, or automated homelab deployment. Local-model adapters require a separately installed/configured server. See [the review](REVIEW.md) for remaining priorities.

Local-first isn't anonymity: explicit refresh, image fetches and playback reveal requests/IP to the providers/CDNs. Respect copyright, licenses, access controls and platform terms; extractor support is not permission to redistribute a work. Consider supporting creators directly.

For publishing art, an owned site/domain and RSS provide a durable home, with video platforms as optional mirrors. Monetization doesn't have to precede making the work.

## License

MIT. Original implementation, not a source-code fork of `youtube-tui`.

When DeArrow returns a successful but empty image response, ytui uses YouTube's standard thumbnail and caches that fallback separately. Startup remains cache-only. Access/network failures do not trigger a provider switch; explicitly retry with `i` to check DeArrow again. Shift-I still selects a thumbnail source for the session.

### Channel and mouse navigation

- `g`: selected video's creator. Cached channel videos open immediately; `r` explicitly loads a finite recent-upload preview. `G` opens the channel's Shorts. Channel previews have clickable **Videos / Shorts** tabs and never auto-subscribe/save/play. Home/End remain first/last item.
- `f` (or `u`): follow/unfollow **locally in ytui**, not in your Google/YouTube account. Unfollowing requires confirmation. Merely browsing a channel does not subscribe.
- Click video rows to select; mouse movement alone never changes selection. The highlighted local video's missing thumbnail loads automatically after a short debounce. Search also loads visible-row images. Startup remains cache-only until navigation/click; `i` forces retry.
- Click sidebar views/groups to open/expand them. Wheel over the sidebar/list navigates; wheel over descriptions scrolls native text. Click description URLs to open, drag to select. Selecting a row never plays it; Enter remains explicit playback.

Playback is independent of the TUI: quitting ytui leaves its mpv running. `x` stops the player owned by the current session; after quitting, control an older player in its own window. ytui does not adopt or terminate unrelated mpv processes.

Video playback explicitly requests mpv's always-on-top mode (`--ontop=yes`), so its window stays above ordinary windows while still allowing minimization. ytui continues to use `--no-config`; your global mpv config is not modified or loaded implicitly. Audio-only playback remains windowless.
