# App review — 2026-11-01

Scope: the current OpenTUI entry point, UI, config, library model/storage, extraction, playback, captions/comments, thumbnail path, Taskfile, and the retained Rust migration/fallback. This was an implementation review with fixes, not a claim that every roadmap feature exists.

## Findings and fixes

| Severity | Finding | Resolution / evidence |
| --- | --- | --- |
| High | OpenTUI ignored the Rust writer lock, allowing two apps to overwrite each other's library. | Added an OS `flock` on the same `library.lock`, held for the session. Verified another OpenTUI store and the real Rust binary cannot acquire it. |
| High | Async saves shared a temporary filename, could race, and were launched inside React state updater callbacks. Some save errors were unhandled. | One synchronous commit boundary owns current state, validates a cloned candidate, writes a private unique temp file, fsyncs/renames it, then updates React. Failed validation leaves the current library untouched. |
| High | Refresh replaced videos with a reduced TypeScript shape, dropping discovery timestamps/unknown fields and sparse metadata. | Merge preserves discovery, local watched/saved/dismissed state, unknown fields, and existing rich metadata when the new response omits it. |
| High | Remote responses and local JSON were barely validated; stored creator URLs were passed through directly. | Full library validation and creator/video identity checks. Refresh constructs a canonical HTTPS YouTube URL from the registered UC ID and rejects mismatched responses. |
| High | Numeric TOML values were ignored because the parser only recognized quoted strings. Invalid config silently became defaults; themes/overrides weren't applied. | Real Bun TOML parsing, bounds/enum/color validation, and all five presets/overrides. Only a missing file uses defaults. Invalid startup config/library now fails visibly before entering the TUI. |
| High | Playback stderr was discarded, multiple players could run, and quit didn't own player cleanup. | One tracked player; configured yt-dlp hook, audio mode, bounded stderr/error reporting, `x` stop, and shutdown kill/reap. Launch still never marks watched. |
| High | Command output had no memory bound. Batch cancellation could leave work alive or allow another creator to start. | Bounded stdout/stderr, per-job abort controller, configured timeout, immediate duplicate-job guard, abort checks between creators, kill/reap on cancel/quit/signals. Successful previous creator commits remain saved. |
| Medium | Sidebar highlight could bounce after state updates. Rapid grouped keys could operate on a stale React cursor. | No active-view synchronization effect that overwrites browsing. Immediate cursor refs make grouped navigation/Enter actions consume the latest selection. Actual rendered-frame tests cover both regressions. |
| Medium | Narrow layouts displayed a library menu and details but no video list; selected rows could move off-screen. | Narrow layout switches the upper pane by focus; bounded windowing keeps the selected video/library row visible. Home/End and three-pane focus work. |
| Medium | The local filter was only a state variable with no input UI. Description lines were truncated and lacked keyboard scroll. | `/` input, Esc clear/cancel, native wrapping, keyboard-scrollable Details focus, and a scrollable help/error view. |
| Medium | Opening the app could fetch arbitrary uncached thumbnail URLs; cached DeArrow was preferred even in YouTube mode. | Startup displays only the cache matching the configured mode. `i` explicitly fetches the selected image through bounded curl, using a fixed HTTPS source, no curl config, and no redirects. Native image errors are shown. |
| Medium | DeArrow behavior was advertised as reliable fallback without a verified service contract. | No silent failover on service/access failures. `dearrow` requests the configured DeArrow path; `url` explicitly chooses YouTube. Live DeArrow compatibility remains unverified, not advertised as working end-to-end. |
| Medium | Caption export could reuse a stale VTT, included VTT headers/timestamp markup, and discarded summarizer stdout. | Fresh per-job staging directory, timed-cue parsing, tags/entities cleaned, source recorded, private atomic text export, bounded optional script stdout saved as `<id>-summary.txt`. Script errors retain/report the transcript path. |
| Medium | Comments were capped only after downloading everything. | Passes `youtube:max_comments=N;comment_sort=top` to the extractor; export is also capped, preserves multiline text, and states sample bias. |
| Medium | Rust legacy migration treated raw seconds (`4491`) as unknown duration and swallowed source read errors. | Accepts seconds and validated clock durations with overflow checks. Missing-both/error sources fail rather than reporting an empty successful migration. New imports use canonical creator IDs/URLs. Existing user data was not reimported. |
| Medium | `task verify` only checked the fallback, despite `task run` launching OpenTUI. | Verification now includes TypeScript typecheck, OpenTUI service/storage/render tests, standalone build and isolated compiled-binary PTY tests, plus existing Rust checks. |
| Low | node_modules, task state and Python bytecode weren't ignored. | Added targeted `.gitignore` entries; dependencies remain pinned/frozen. |

## What is still missing or limited

- Historical note: the old Rust TUI launcher is no longer available; Rust is retained only as the one-time legacy TSV importer.
- No built-in model client, ASR, caption-language picker, downloads, OAuth, PeerTube, playback IPC/progress/resume, undo, or mouse selection. The summarizer remains an explicitly configured executable.
- The refresh follow-up now separates lightweight listing from selected-video details (see below). It still checks each creator's recent window on every explicit refresh; it is not an HTTP delta/ETag sync or full-history archive. Live network speed remains unmeasured.
- Native image sizing/protocol correctness still needs human review in the user's actual terminal. OpenTUI supports auto/kitty/sixel/blocks here; legacy `halfblocks` and `iterm2` settings map to blocks, not fabricated native iTerm2 support.
- Image byte/HTTP limits exist, but thumbnails and subtitle downloads can still need stronger decoded-pixel, aggregate disk-budget, and cache-eviction policies. Caption exports currently choose an English track, not a user-selected language.
- JSON commits remain in-memory plus synchronous durable writes. Large-library latency should be measured before selecting SQLite/indexing. No benchmark claim is made.
- Child cleanup tests cover directly owned executables. General process-tree/group supervision, especially tools that spawn grandchildren, remains follow-up hardening.
- The Rust fallback retains its older thumbnail/summary behavior; it is not the newly reviewed primary UI. Don't assume the two interfaces have complete parity.
- Previous binaries did not honor the new lock: close all old ytui instances before launching this build.

## Verification

- Final `task verify` passed: **27 OpenTUI tests + 20 Rust tests**, strict TypeScript checking (including tests), Rust formatting/Clippy, builds, and both compiled-binary PTY suites.
- After an explicit installation, restart existing processes to use the new standalone build.
- Earlier OpenTUI rows missing discovery timestamps are normalized to `0` (unknown) in memory for Rust compatibility; startup does not rewrite the file. The normalized schema is persisted only on an actual commit. Lost historical discovery timestamps cannot be reconstructed.
- All new tests use temporary libraries/configs and fake downloader/player/curl/scripts. No real creators were fetched or played, no Google/model service was contacted, and user state/config was not migrated or modified.
- OpenTUI service tests cover TOML, invalid schema, shared locks, private atomic writes, refresh merge, bounded commands/cancel/failure, canonical identity/count, stale-caption avoidance/parsing, summary export, comment extraction caps, player failures, and mode-specific thumbnails.
- Native OpenTUI rendered-frame tests cover persistent sidebar movement, rapid input, narrow video navigation/windowing, local filter, highlighted-creator refresh, persisted batch refresh, cancel/duplicate guard, and offline startup.
- Both actual binaries have offline PTY tests. The OpenTUI suite verifies rapid navigation, refresh/persistence, player failure, captions/comments, cancel/reap, and terminal restoration. Cursor-positioned screen diffs are decoded for status assertions instead of treating a repaint as proof of success.
- Run `task verify` for current executable evidence. Live YouTube/DeArrow, actual local model output, and user visual approval remain separate checks.

## Refresh performance / oversized-output follow-up

The previous bulk implementation was serial and expanded up to 15 videos per creator into full JSON (formats, subtitles, signed URLs included). Repeated runs did the same network/extraction work even for known IDs. That explains both avoidable latency and the likely `Command output exceeded ...` failure path; the 16 MiB runner cap itself was intentional.

Changes:

- All channel discovery now forces `--flat-playlist`; a bounded worker pool defaults to three creators, configurable 1–4 with `refresh_concurrency`.
- Results commit as each creator completes, using current store state. Progress reports checked/total, active, new and existing IDs. Repeated discovery merges/deduplicates; no per-video detail fanout is added by `Shift-R`.
- Single-creator `r` with `metadata = rich` hydrates at most one selected/first video after the listing is saved. `fast` skips that follow-up.
- `m` loads only selected-video details, with a persisted 24-hour cache; `Shift-M` forces an update. Local state survives late detail responses.
- Detail and comment commands use yt-dlp field projection, excluding bulky format/stream inventories. The projection syntax was verified with the installed yt-dlp against a local info-JSON fixture, without contacting YouTube.
- The output cap stays at 16 MiB. A forced 17 MiB fixture is rejected before commit; existing library bytes remain identical. First failure aborts other active workers and stops queue scheduling; no provider fallback is attempted.
- Five new service/worker tests plus two native UI tests prove real parallelism bounded at three, cache/new/existing counts, failure/reaping, configured bounds, output-limit preservation, cache TTL/force, rich single-video follow-up, and `m` behavior. These are correctness tests, not a live-service speed benchmark.
- Refresh concurrency defaults to three; configuration changes are explicit and separate from library migration.

## Intentional search and direct-link follow-up

The user approved narrowing the old “no global search” restriction: explicit queries and direct video links are allowed; unsolicited discovery remains excluded. Updated AGENTS.md, roadmap, README, and CLI help accordingly.

- `f`: submit a YouTube query explicitly. Flat yt-dlp discovery only, 20 results per page, `n` explicitly replaces the page, maximum five pages. Provider order is labeled, not presented as chronology or algorithm-free discovery. No requests while typing.
- `o` or `ytui VIDEO_URL`: canonicalized, allowlisted single-video preview. Playlist/tracking parameters are discarded. No automatic playback or subscription.
- Results remain in memory until explicit saved/watched/dismissed actions retain them through LibraryStore. Existing state, discovery fields and unknown library fields survive; unsubscribed creators do not enter Inbox. Metadata/export/image/player actions work on temporary results too.
- Shared command timeout/output bounds and abort/reap apply. Failed/cancelled requests preserve previous results and library bytes. Identity-less results are skipped with a count; no invented dates/durations.
- Verification: 36 OpenTUI fixture/native-frame tests, TypeScript checks, standalone build, and compiled-binary PTY tests. PTY covers explicit search submission, saving without subscribing, CLI URL previews, and terminal restoration. yt-dlp pagination semantics were additionally checked with an offline patched extractor (second page returns indices 21–40); this is not live YouTube evidence.
- Full `task verify` is blocked at Rust tests: offline Cargo cannot obtain uncached `aligned v0.4.3`. Rust formatting passed; Rust compilation/Clippy/LSP diagnostics are not newly verified. No Rust source changed. Live search/extraction and human visual acceptance remain unverified. No installed binary or user library/config was replaced.

Next review checkpoint: run `task run`, inspect `f`/`o` and narrow layouts, then test a user-chosen real query/link explicitly. Creator/playlist editor parity remains separate work.

## Search thumbnail follow-up

- Search and direct-URL previews now automatically fetch the highlighted result's thumbnail when `thumbnail_mode` is enabled. Requests run in a serialized background queue; moving selection, leaving results, Esc, and quitting cancel/reap work. Startup/library browsing stays cache-only, and `off` is respected. No page-wide image fanout or library writes.
- Reduced the image layout's minimum height so normal narrow/stacked terminals (80×28 and 110×32) show a substantial image above the selected-video text instead of silently omitting it.
- Replaced the obsolete DeArrow URL with the endpoint in the [official API docs](https://wiki.sponsor.ajay.app/w/API_Docs/DeArrow): `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=…`. Empty responses (including documented HTTP 204) fail without caching a blank image. No redirects or YouTube fallback are introduced; `i` retries explicitly.
- Verification: 41 OpenTUI tests pass, including actual orange image pixels in final captured native frames at wide/narrow sizes, next-page loading, selection/cache reuse, error/retry, disabled mode and child cancellation/reaping. TypeScript checks, standalone build, and compiled-binary PTY tests pass; PTY captures show rendered search/URL images. Service tests reject no-content responses. All media verification uses fake tools and a local PNG; docs review is not proof of live service availability.
- Native rendered-frame and real PTY tests provide automated visual evidence; human terminal/image-protocol acceptance remains pending. No installed binary, user config or library was replaced. Existing offline Rust dependency blocker from the previous checkpoint remains outside this TypeScript-only change.

## Keyboard, layout and recovery review

Inspected the built app before and after in an isolated 80×24 Rex tab. The earlier footer cut shortcuts in half, separator rows displaced content, status encouraged refresh even with populated data, and unknown counts dominated Details. The revised layout spends those rows on content and gives whole, context-specific shortcuts priority. Empty Watch Later explains how to save; short narrow screens dedicate the body to the focused pane. Unknown counts are omitted rather than shown as zero.

Esc no longer jumps to row one when idle, Shift-Tab reverses focus, and Home/End in Details now go to the description boundaries. A resize below minimum no longer leaves invisible video actions active. Watch/save/dismiss feedback names the video and the resulting state. Manual thumbnail reload bypasses the cache: an unreadable DeArrow image can now be replaced without switching providers. Automatic fetches still use cached files.

Remaining design debt: pane focus and the active library view remain separate concepts; the UI still has many single-letter shortcuts, and OpenTUI lacks an undo action for accidental toggles. Native block rendering and recovery are fixture-tested; Kitty/Sixel aesthetics and live DeArrow availability still need terminal/provider-specific review. No user library, config or installed executable changed.

## Search history recall

- Successful searches append to a local, bounded `search-history.json` (newest first, deduplicated, max 100, validated on load). It is separate from the canonical library schema and is not part of library commits.
- In the search box, Up/Down cycle the recalled queries. Typing filters history by substring first, then falls back to recency order; an empty box recalls the full recent list. Selecting fills the input; Enter still sends explicitly.
- Verification: new native-frame test covers store-then-recall, substring filtering, and the persisted file. Full OpenTUI suite is 44 tests + compiled PTY, all passing. No live network was used; history is fixture-only.

## Open design questions raised by the user (not built)

- Thumbnail grid/poster view of all loaded results: deferred. The established image principle requires a large explicit detail region and forbids a tiny footer strip; a grid view would need its own layout decision and is speculative until a real use case is confirmed.
- Mouse click-to-jump (Ctrl-O/click): deferred; larger scope than the keyboard-first design and unverified against OpenTUI mouse support.
- "Custom algorithm"/personalized discovery: intentionally not built. The product separates a trusted creator inbox from deliberate search/URL retrieval; neither is an unsolicited recommendation feed.

## Decisions and notes (Watch-Later-as-decisions)

- Added `decision` (`watch|read|do|skip|null`) and `note` to the shared Video schema in both `src/model.rs` and `opentui/src/model.ts`, with serde/JSON `skip` defaults and validation (notes bounded to 2000 chars, no control/bidi characters; invalid decisions rejected). Both binaries read/write the same fields.
- `Library::merge` and OpenTUI `mergeRefresh` preserve `decision`/`note` across refresh, like watched/later/dismissed. A Rust test proves a refreshed entry cannot erase them, and that serde round-trips `"decision":"do"`.
- OpenTUI: `e` cycles a video's decision (null→watch→read→do→skip→null); `watch` also saves to Watch Later. A **Decisions** sidebar view (`5`) lists videos with any decision. Notes are stored and preserved but the note editor is not yet wired in OpenTUI (set via the Rust fallback or library file for now).
- Verification: full `task verify` passes — 45 OpenTUI tests (incl. decision cycling + merge preservation), Rust model/CLI tests (incl. decisions round-trip and note validation), TypeScript, both PTY suites. `cargo fetch` resolved the earlier offline-dependency blocker.

## Google Takeout one-way import

- Added `import_takeout(library, dir)` in `src/model.rs` and `--import-takeout DIR` in the CLI. Reads `YouTube and YouTube Music/subscriptions/subscriptions.csv` (Channel Id/Url/Title, header-name tolerant), `playlists/Watch Later.csv`, `playlists/Liked videos.csv`, and other `playlists/*.csv`.
- Subscriptions become creators; Watch Later/Liked become videos (Watch Later marked `later`); other playlists become local playlists with stub videos so membership validates. Includes a small RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF) with no new dependency.
- One-way and idempotent: merges by channel/video id, never duplicates, never writes back to Google, never touches the source files. Sparse metadata is preserved (no invented dates/durations); refresh fills details.
- Verification: two Rust fixture tests (full import + idempotency; quoted CSV + missing files), CLI end-to-end run against a synthetic Takeout directory, full `task verify` (45 OpenTUI + 18 Rust model + 5 CLI + PTY). All offline; no real Takeout or Google account used.

## Media-library expansion — supersedes earlier import/decision claims

The old Rust Takeout implementation guessed CSV columns, silently ignored read errors, invented a creator ID and was not exposed by the installed OpenTUI CLI. It was removed, not carried forward. The primary CLI now handles extracted Takeout folders with a bounded CSV parser (escaped quotes/newlines/BOM, malformed quoting rejection), ID/time-only and combined/paired playlist tables, canonical subscriptions, likes separate from Watch Later, and optional deduplicated JSON history visits. Unknown creator IDs are empty, never fictional UC IDs. Preview is nonmutating; confirmation binds current/proposed data and exact private backup precedes commit. Sources stay unchanged. Unsupported/localized headers and HTML history are reported. No actual user export has been supplied for compatibility verification.

Removed decision cycling and Decisions view without deleting old fields. Added Liked/History/Downloads views, typed offline filters, creator follow/unfollow (UC identity or explicit creator URL resolution), and local playlist command CRUD/membership/order. A compiled PTY test caught and fixed stale-text submission when typing a command and Enter in one terminal burst.

Search now shows inline images for visible rows, keeps the primary large Details region, and serializes/cancels image work as the window changes. Stable row keys avoid the earlier experimental native-renderer remount problem. Shift-I explicitly cycles source for this session; no config rewrite/failure fallback. Inspected an isolated Rex 80×24 screen with three image rows and End jumping to rows 19/20; only fake tools and a local PNG were used.

Downloads use private staging, bounded output/timeout/file/aggregate disk limits, cancellation and final manifests. Single explicit job, not a durable scheduler. Completed orphan manifests can be adopted after a failed library commit. Enter prefers a verified local file; no implicit streaming fallback if it is missing/changed. mpv saves/resumes its own position; stop gets SIGTERM with a kill deadline. Subprocesses run in their own process groups so cancellation also targets helpers. This does not provide IPC/live progress or cross-device synchronization.

Optional configured OpenAI-compatible endpoint: loopback by default, remote requires explicit opt-in, no auto model installation/provider fallback. Summary/Q&A uses bounded source excerpts and reference validation, no tools, and writes review-only org drafts in the data directory with numbered source/provenance. Drafts can be read in the TUI. Valid citations do not establish truth. No org notes are read or modified. Missing captions remain errors. Feed export emits only completed chosen downloads; private/authenticated hosting/Jellyfin setup remains the operator's responsibility.

Verification includes fixture/native-frame tests and an added compiled-binary library flow: preview/bad-token/backup, import provenance, download, local playback/resume argv, summary/Q&A drafts, playlist commands, feed export, confirmed deletion, and terminal restoration. All media/model/provider tests are offline. Rust analyzer executable is a broken rustup shim (`Unknown binary 'rust-analyzer'`), so no LSP-clean claim is made; compiler/Clippy evidence is separate. No real library/config/installed binary was replaced by this expansion.

Final expansion verification: `task verify` passed with 59 OpenTUI tests, 17 Rust unit + 5 CLI tests, TypeScript/rustfmt/strict Clippy, standalone builds, all three PTY suites. The added process-group test also proves cancellation terminates a spawned helper. Live-provider/model and actual user-export verification remain separate; only fixture files were used.

## Shortcut modal polish

Replaced the prose help page with a centered, bordered overlay over the still-mounted dimmed library. Grouped key/description rows align consistently; wide terminals use two columns and narrow terminals stack groups. Status/error details are behind `!` instead of preceding the shortcuts. Keyboard scrolling supports arrows/j/k, PageUp/PageDown and Home/End; Esc/?/q close without changing the underlying selection. Draft-note viewing remains separate. Verified native final frames at 50/80/140 columns and inspected an isolated Rex 80×24 modal; no user data or installed binary touched.

## Searchable shortcuts and blue Frappé

`/` within the shortcut modal now focuses a local key/action/category filter. Enter keeps the filter for browsing; Esc while searching clears/exits search before a second Esc closes the modal. Search text (including q, ?, or shortcut letters) never invokes underlying library/player actions. Empty results show a clear message; the library's own filter is unchanged. Added a native rendered-frame/input regression test.

Default Frappé accent is now the palette's blue (#8caaee), with surface-1 selection contrast. Dark background/text and the rest of Frappé remain unchanged; explicit overrides still win. Rust fallback's default accent matches. Theme tests cover palette/selection and overrides. README now includes actual Takeout export selection and preview/confirm steps. No user config was rewritten.

## Imported metadata resolution and sidebar organization

The user reported applied Takeout rows still showing unknown titles/creators. This was missing metadata enrichment, not evidence of failed ID import: common Takeout tables only supply IDs/time-added. Added explicit `y` / `--index-metadata SCOPE --limit N`: at most 50 chosen-view items, two workers, projected metadata, configured thumbnail caching, current-state commits, counts-only console progress. No AI or credential access. Successful lookups persist immediately, preserving local flags/notes/visits/memberships; selected identity remains anchored during chronological reordering. Failures defer the affected record for 24 hours and stop/reap siblings and queued work; m/M retries selected. Storage errors propagate, not mislabeled as unavailable media. Missing titles are not invented or reported resolved.

Creators and playlists now live in collapsed groups; Dismissed is tucked under Archive. Enter expands/collapses independently of the active view, including rapid grouped input. Library means all locally known items, not a feed. Viewed/history combines imported visits with manually marked videos without setting completion flags; Imported visits remains a separate view. Empty history explains the JSON/--history requirement.

Privacy boundary: did not open the user's import, library, titles, creator list or history, and did not execute live metadata/image requests. All evidence is synthetic: worker tests verify the two-worker bound, cancellation, first-failure behavior, current-state preservation and storage failure; native frames cover grouping/enrichment and history visibility; compiled library-flow PTY resolves fixture IDs and checks counts-only CLI output. No real library/config/installed command was changed.

## Binary compatibility and explicit indexing continuation

Older binaries may reject the extended imported schema. Upgrade the executable instead of resetting or rewriting library data to satisfy an old validator.

Explicit CLI `--drain` performs a finite chosen-view metadata pass. Each batch caps at 50 with two workers. Private/deleted/unavailable, age-restricted, explicitly region-unavailable, and identity-mismatched records are deferred without accepting invalid metadata or bypassing access restrictions. General provider/access/network errors stop the pass. Error classification never prints IDs, titles, or raw provider errors. The indexing process owns the shared writer lock; close/cancel it before opening the TUI.

Fixture tests cover finite continuation, stopping, and rejecting mismatched metadata while continuing unrelated entries. Historical verification passed 74 OpenTUI tests plus Rust/PTY suites; live library activity is not included in this public review.

## Semantic readability and description navigation

Shared metadata styling now distinguishes title/creator/date/duration/state/stats with Frappé colors and textual labels; local rows add breathing room. Fixed-height controls and reserved description space prevent short stacked layouts from shrinking link instructions away.

Description URL parsing is bounded and rejects controls, credentials and non-HTTP(S) schemes. Text remains selectable; links underline and highlight on hover/keyboard selection. Brackets select/scroll to links; Enter or a normal click activates, while real drag selection does not. An actual native mouse regression revealed isDragging=true even for a stationary click; activation instead tracks the pressed link and actual drag events. External links carry optional native terminal hyperlinks and explicitly invoke the OS opener with validated argv, never shell strings.

YouTube videos open cached/fetched previews inside ytui without autoplay; creator/playlist/search links stay internal too. Creator lookup/listing and playlist previews remain flat and finite, not recommendations or automatic subscriptions/library writes. Unsupported YouTube paths surface an error rather than silently escaping to a browser. Playlist metadata preserves unknown creator IDs. Normal external web links open the browser only on user action. Native terminal modified-click URL autodetection remains host-controlled.

Tests cover URL punctuation/scheme/authority safety, native semantic color spans, hover/click/drag selection, projected/flat playlist parsing, safe opener argv, cached video navigation without requests, internal creator/playlist clicks without playback or persistence, and link/footer visibility at 80×24. Existing provider/process/storage and compiled PTY suites remain offline. No browser or real video/audio was launched during verification.

Final readability verification: task verify passed (81 OpenTUI tests, 17 Rust unit + 5 CLI, strict TS/rustfmt/Clippy and all three PTY suites). Inspected a fixture-only Rex 80×24 Details view with selected link, semantic colors, and visible footer controls; installed binary matches the verified build. Existing user data/config were not reset or rewritten for this change.

## Alignment, sidebar selection and compact navigation

Indented library/search metadata to align creator names with title text rather than the selection gutter. Sidebar row backgrounds now fill the entire allocated row, not only the label glyphs. Compact startup focuses videos; small/short windows use a clean focused-pane layout (h/l/Tab exposes Library/Videos/Details). Resizing a sidebar-focused large window to compact surfaces videos without resetting video selection; explicitly opening Library afterward is respected. No user data was inspected; native-frame tests verify text-column alignment, full-width highlight colors, 80×24 and 50×16 startup/navigation, and live resize behavior. PTY navigation explicitly focuses Library rather than assuming startup focus.

## User-approved empty DeArrow fallback
An empty successful DeArrow image response now falls back to the standard YouTube thumbnail. Separate dearrow-fallback cache entries preserve source identity and work offline afterward; forced fetch retries DeArrow. A successful fallback replaces stale DeArrow cache data so a formerly corrupt preferred image cannot mask it. Curl/access/network failures still surface without fallback; both sources remain bounded, cancellable and atomic. Fixtures cover empty responses, cached original reuse, independent source caches, forced retry and empty original failure. No personal video data or live providers were inspected.

## Channel browsing, mouse navigation and highlight thumbnails

User authorized automatic thumbnail loading after explicit navigation/hover. Local highlighting now queues only the selected uncached image after 150 ms; changes cancel/reap obsolete requests. Startup is still cache-only and visible-row search loading stays bounded. Mouse hover/click selects video rows without playback; sidebar click opens views/groups and wheel navigates sidebar/list. Native descriptions/links retain wheel/drag selection.

g/G opens selected creator Videos/Shorts, with clickable tabs and finite flat provider extraction; cached channel videos need no metadata requests. r explicitly refreshes channel previews. Nothing is subscribed/saved by browsing; u subscribes locally only, not on YouTube. Home/End replace the former g/G position keys. Native fixture tests cover offline startup, debounced rapid selection, hover loading, channel cached jump, Shorts argv bounds, tab/sidebar clicks and unchanged library state.

## File-first batch notes and independent mpv

User-approved notes now default to ~/Documents/org/yt-notes (absolute notes_directory override). Creator/title/ID filenames are byte-bounded and exclusively created; reruns never replace user edits or existing symlinks. Notes carry original link, creator, model/date/status, summary and full numbered source; newly fetched captions retain real cue times. Missing cached times are not invented. File and directory entries are synced before a job is durably marked done. Failed/cancelled inference preserves the transcript note; failed notes remain openable. Source excerpts are bounded for small local models, including oversized individual caption lines. Local model requests bypass inherited proxies to prevent loopback transcripts leaking through proxy environment variables. Agents/models receive no tools or authority over other org files.

Space selects up to 100 videos; z/t enqueue summaries/transcript-only notes without focus stealing, saving temporary search results, subscribing, or modifying library state. One serial worker persists a bounded queue before execution, deduplicates active jobs, continues past record failures, and stops on persistence errors. K pauses/cancels, J resumes explicitly; startup never runs recovered jobs. Counters and completion/failure messages stay visible. e suspends the renderer and opens Neovim; V retains an optional bounded preview. Background jobs, foreground question generation and the editor are all drained/reaped before shutdown/lock release; cleanup still restores the terminal if final queue persistence fails, leaving its previous durable file unchanged.

TUI quit preserves only the owned mpv process, with independent stdin/stdout and private file-backed stderr so parent exit cannot cause SIGPIPE. x still stops the current session's player; another instance never adopts/kills old players. Fake-player lifecycle tests verify survival and continued stderr writes after parent exit. The private player log is unlinked on detach/exit; as a user-controlled long-lived process its stderr disk usage can grow until player exit.

Verification includes synthetic native batch navigation/explicit editor callbacks; source preservation, proxy-boundary, filename/collision/symlink, directory durability, cancellation and queue recovery/persistence tests; and a compiled PTY suite covering batch execution, explicit restart resume, foreground cancellation source preservation, actual fake-editor handoff and SIGTERM cleanup, persistence-error terminal restoration, writer lock release and independent fake-player heartbeat. All test notes use isolated output directories; no live YouTube/model requests are part of verification. Existing personal notes/config/library were not used as fixtures.

Final evidence: task verify passed with 127 OpenTUI tests, 17 Rust unit + 5 CLI, strict typecheck/rustfmt/Clippy and all four PTY suites. The notes PTY suite also passed three consecutive standalone runs after waiting for the editor's actual terminal-resume transition. Installed primary binary byte-matches the verified build. No live FM model quality or real mpv playback claim is made.

## mpv always-on-top

Primary local/stream video playback and the compatibility launcher now pass --ontop=yes explicitly. This is necessary because ytui uses --no-config and intentionally does not load arbitrary mpv settings/scripts. Audio-only mode remains windowless; minimization is not overridden. Fixture argv tests cover both launchers and local media; no real media was launched for verification.

## Click-only video selection and yank URL

Removed mouse-over video selection from local and search result rows; movement alone no longer changes focus, highlight, or local thumbnail target. Explicit left click and keyboard/wheel navigation remain; description-link hover styling is unaffected. Plain y now copies the currently highlighted video's canonical URL through OpenTUI's best-available clipboard service, with bounded host transfer, terminal fallback, disposal and no clipboard reads or startup activity. Terminal-only delivery reports a request rather than falsely guaranteeing host clipboard success. Existing metadata indexing moved to Shift-Y, including help/status/docs. Native fixture tests cover local/search hover versus click, no hover fetch, canonical URL callback and typing isolation, unchanged library state, and retained Shift-Y indexing. Tests do not overwrite the user's actual clipboard.

## Detached CLI note worker

The note executor is now independent of the renderer. The headless entry dispatches CLI actions before lazily loading the TUI; CLI and TUI share the same extraction services. z/t or --enqueue-summary/--enqueue-transcript commit jobs and launch the exact current source/compiled CLI in a detached process with no terminal streams. Quitting/unmounting closes only the polling client. The singleton worker drains the authorized batch then exits; there is no permanent daemon, restart service, startup fetch, or library mutation/worker library lock.

Queue schema 2 persists pause intent, pause generations and config-path affinity. Short, nonblocking flock transactions reload current state before each mutation; a separate lifetime worker lock serializes execution. The final empty check releases singleton ownership under the queue transaction to protect enqueue/exit handoff. Startup/status preserve running records without recovery or launching. Explicit resume recovers orphaned work. Async bounded retries cover brief lock contention and pending-worker startup without blocking input or implicitly resuming recovered work. K/--notes-pause aborts and reaps the active tool; J/--notes-resume resumes explicitly. --notes-status and note submissions work while the TUI holds its normal library writer lock. Existing --summarize/--ask remain synchronous independent actions; v remains foreground and is cancelled on quit.

Independent review found and prompted fixes for config mismatches and late publication: incompatible active-batch --config paths are rejected, the executor loads the bound config per job, and an already-published successful note remains done when pause races completion. Config edits at the same path apply to subsequent jobs. Migration reads v1 without writing until an explicit action; older binaries must be closed before upgrade. Crash between note publication and done commit may produce an additional note on explicit retry, never overwrite existing notes. Forced worker termination cannot guarantee cleanup of external tools; normal pause/SIGINT/SIGTERM drains them. No logout/reboot auto-restart guarantee is made.

Final evidence: 142 OpenTUI tests / 870 assertions pass; strict TypeScript and rustfmt pass. Source CLI integration tests cover real parent exit, concurrent subprocess submissions, duplicate prevention, two config paths, pause/recovery and read-only library access while its writer lock is held; the CLI suite also passed three repeated runs. Rebuilt standalone binary and all three OpenTUI compiled PTY suites pass, including gated summaries completing after TUI quit, active-worker observation on reopen, competing-worker refusal, offline paused reopen, TUI/CLI pause-resume, transcript-only jobs, editor handoff, foreground cancellation and independent fake-player heartbeat. Follow-up independent review approved the fixes. All model/provider/player interactions use isolated offline fixtures.

Full task verify reaches passing OpenTUI tests then is blocked by missing offline Rust dependency adler2 v2.0.1; Rust test/lint/build and Rust PTY cannot be claimed clean. rust-analyzer is only a rustup shim and reports that the component is unavailable. The current OpenTUI build is target/release/ytui-opentui; no installed ytui, user library/config or personal notes were changed for this slice.

## 2026-12-27 — visual hierarchy and contextual filtering

- Quieter two-row header, spaced split-pane gutters, softer video selection, accent key hints, and nonzero-only note counts. Frappé and user theme overrides remain intact.
- Extracted `Detail.tsx`: preview-first large image, two-row wrapped title, muted approximate release date, description separators, and compact metadata scrolling. Fixed nearest-edge scrolling when a selected description link exactly fills the viewport.
- `/` targets the focused pane. Sidebar search reveals matching creator/playlist names within collapsed groups without changing their expansion state or filtering videos. Video filtering remains independent. Enter retains the filter; Esc clears it. Input and footer explicitly name their target. Activation/refresh use filtered sidebar identities, not unfiltered row offsets.
- Evidence: all 145 Bun tests passed; strict TypeScript passed. Latest label-only polish reran 43 UI/sidebar tests successfully. All three compiled OpenTUI PTY suites passed. Terminal layout was reviewed at 80×24 and 160×44 with network/player executables disabled. No captured library data or screenshots are included in the repository; live-provider behavior remains unverified.
- Installed current build as `~/.local/bin/ytui`; byte-for-byte comparison passed. Existing running sessions need reopening to load it. Rust fallback unchanged; not reverified for this UI-only slice. Human visual review remains the aesthetic acceptance boundary.

## Public snapshot verification

- Removed private development activity and personal workflow references from the public documentation. Demo data and automated fixtures are synthetic; local state, credentials, dependencies and build artifacts are excluded.
- All 145 OpenTUI tests pass (887 assertions), strict TypeScript checking passes, and all three compiled OpenTUI PTY suites pass using offline fixtures. Rust formatting passes.
- Full `task verify` stops at Rust tests because `aligned v0.4.3` is missing from the offline Cargo cache. Rust tests, Clippy, build and PTY checks are not newly verified.
- Automated secret scans cover the publication files and both commits of the previous remote history. No credentials were detected; scans are not a guarantee of absence. The published snapshot starts a new history with GitHub noreply commit metadata rather than retaining the old personal-email metadata.

## Quiet chrome and responsive guidance

- Replaced the two-row brand banner and repeated focus line with one row of clickable Library/Videos/Details tabs. Idle status is hidden, returning three rows to content; inputs and meaningful status each reserve their own row only while needed.
- The footer shows at most six complete, terminal-cell-aware keycap hints, preserving help/quit and foreground cancellation. Note counts stay separate from concise notices. Successful note/file notices omit long paths; full status and queue errors remain available in `?` → `!`.
- Undersized windows show a centered resize card with current/minimum dimensions and a styled quit control, degrading safely at tiny sizes. Submitted video filters retain a visible indicator below 76 columns.
- Preview titles reserve only the required one/two rows. The source URL scrolls with the description; link controls appear only when Details is focused, rather than repeating a fixed URL and instructions in every frame.
- Evidence: 168 OpenTUI tests / 1,030 assertions, strict TypeScript, Rust formatting, standalone build and all three compiled OpenTUI PTY suites pass. Native frames cover 50×16, 80×24, 160×44, Unicode keycaps, small-terminal resizing, pane-tab clicks, narrow submitted filters and full-path diagnostics. Fixture-only Rex captures reviewed wide, compact and undersized states with generated local images and disabled network/player tools. No screenshot or personal library content is included in the repository.
- Full `task verify` remains blocked at Rust tests by uncached `aligned v0.4.3`; Rust compilation, Clippy and Rust PTY are not newly verified. Existing installed executables and user data/config are unchanged. Human aesthetic review remains pending.

## Medium-width layout and Frappé red accents

- Removed the intermediate Library-over-Preview stack. At 90–119 columns, local browsing keeps Library beside Videos; Details gets the full body. Smaller/shorter windows retain focused-pane navigation, and desktop windows retain three panes.
- When the dedicated detail region is wide enough, cached thumbnails sit in a substantial left-hand column, aligned with the title, with metadata/description on the right. Narrow detail regions retain vertical stacking. Explicit flex dimensions reset on layout changes; selected source links remain visible through resizing in either direction.
- Default Frappé accents are red (`#e78284`) across active borders, tabs, keycaps and links, with existing dark surfaces and semantic metadata colors retained. The brand is bold red, including the resize card. Sidebar rows omit idle bullets, dim group labels and emphasize selection. Explicit color overrides remain authoritative; no user config is rewritten. Rust fallback uses the same default accent.
- Evidence: 176 OpenTUI tests / 1,097 assertions, strict TypeScript, Rust formatting and all three compiled OpenTUI PTY suites pass. Native regression coverage includes 90/100/119-column browse/detail geometry, image pixels, bold red brand spans, override propagation and repeated image/link resizing across compact/desktop layouts. Fixture-only Rex captures reviewed the 100×36 browse/detail views with local generated images and network/player tools disabled.
- Full verification still stops at uncached offline Rust dependency `aligned v0.4.3`; Rust tests/build/Clippy/PTY are not newly verified. No screenshot, actual library data, installed executable or user configuration was changed or included.

## Persistent compact browsing preview

- Compact local browsing now retains a top image-and-title preview while Videos or Library remains usable below it. The image stays on the left with readable metadata beside it; the preview uses 5–8 rows, capped near one third of the supported viewport. Clicking it expands Details without playback; changing pane focus no longer hides the browsing thumbnail.
- List/sidebar pagination accounts for the preview and optional status/input rows. Desktop three-pane views and explicit thumbnail-off mode are unchanged. Startup remains cache-only; placeholders and decode failures never initiate network work or provider fallback.
- Evidence: 180 OpenTUI tests / 1,153 assertions pass, strict TypeScript and all three compiled OpenTUI PTY suites pass. Four native image-pixel regressions cover 50×16, 80×24, 100×36 and 119×28: thumbnail and navigable rows together, keyboard movement, Library focus, explicit expansion, and unchanged library bytes with network/player executables disabled. Fixture-only Rex captures checked 80×24 and 50×16 with generated cached images; no private screenshot/library content was copied into the repository.
- Current full verification stops at Rust tests because Cargo.toml/Cargo.lock no longer match under `--locked`; this unrelated in-progress dependency work was not modified. Rust formatting passed; Rust tests/build/Clippy remain unverified for this checkpoint. No installed executable or user configuration was replaced.

## Launch documentation and actual terminal demo

- Replaced the oversized README with an overview, source setup, first-run flow, everyday keys, demo preview, and explicit limitations. Preserved the detailed reference in `docs/USAGE.md`. `docs/LAUNCH.md` provides reviewable repository description/topics, video title/description/tags, chapters, and social copy; no GitHub setting or external post was changed.
- User-selected public examples: Ali Abdaal, ThePrimeagen, and Vsauce. Explicit bounded flat extraction fetched four uploads each plus thumbnails, without cookies, personal state, or video/audio downloads. Dates/descriptions absent from flat metadata remain unknown. This retrieval is distinct from offline regression evidence and does not verify real playback, live search ordering, or models.
- Recorded the compiled app in an isolated 144×36 PTY. A standard asciicast v2 stream drives the pure-terminal GIF and 1920×1080/24fps silent MP4; it is not the superseded fictional-art slideshow. Search during capture replays cached public entries and is disclosed. Source snapshot and final disposable library match; 11 rendered-frame/state checks pass, with exactly one replay extractor call and no player/network-tool invocation. The actual personal library/config checksums remain unchanged. Public cast scan found no personal path/token/temp-directory markers. Real thumbnails are third-party artwork, not relicensed under MIT.
- Corrected the stale search footer to Ctrl-F, retained the known creator name when following an unretained search result, and added regression assertions without silently retaining the result. The standalone PTY search test now uses Ctrl-F rather than the reassigned plain f.
- Evidence: `task verify` passes, including formatting, 181 OpenTUI tests / 1,162 assertions, 10 Rust tests, strict TypeScript, Clippy, standalone builds and all three PTY suites. This supersedes the earlier Rust cache/lock blockers for the current checkout. Biome reports 29 warning-level complexity/hook diagnostics; an existing React image test emits an act warning. Rust LSP diagnostics were not run. Recording/render helper self-tests, syntax checks, asset probing, privacy scans and local documentation links/anchors pass.
- No installed command was replaced. No commit, push, upload, account write or GitHub metadata edit was made. Human review of the final footage/copy remains the publishing gate.

## Native Kitty promotional capture correction

- Replaced the block-mode/pyte-derived promotional MP4, GIF, and screenshot with a real macOS ScreenCaptureKit recording of a dedicated Kitty window using `image_protocol = "kitty"`. The old asciicast remains only a portable text/block-mode companion, not the source of the advertised image quality. README, recording instructions, and launch copy now distinguish them.
- Kitty uses a new isolated instance, `--config NONE`, per-process overrides, and a private temporary control socket. The capture helper requires one exact-title window owned by Kitty and uses `desktopIndependentWindow`, with audio/microphone/cursor disabled and no display-capture fallback. It checks existing permission without requesting or changing it. Its AppKit initialization presents no window. Only the demo instance is controlled and closed; the agent-created Rex task tabs were cleaned up.
- Native capture passed 12 screen/state checks, with one audited offline search replay and no playback/network tools. Public source and final disposable library match. Real ytui library/config and Kitty config checksums are unchanged. Actual native frames for all three chosen creators were reviewed; the corrected crop preserves the full app header/footer and removes only window chrome. No thumbnail graphics were composited in afterward.
- Corrected MP4: 1920×1080, H.264, 30fps, exactly 56 seconds, one video stream and no audio. Native master retained at 2514×1462. README GIF uses 1280px/6fps; GIF palette/downscaling remain distinct from MP4 quality. Python syntax, warning-free Swift compilation, help, and 6 argument/refusal checks passed. No app code was changed by this correction; prior app verification remains as recorded above. No uploads, pushes, installed-command replacements, or user config edits.

## Native modal regression, warm notices, and paced keycast demo

- The user-supplied screenshot exposed a real Kitty rendering issue: native image graphics appeared over the text Help modal. `App` now suppresses native thumbnails in Detail, compact preview, and search rows while Help is open; closing Help restores cached images without changing config, selection, user state, or thumbnail workers. Image decode-error state is preserved. Actual isolated Kitty screenshots confirm the image is absent over Help and returns afterward, not just in block-mode tests.
- Meaningful `app-status` notices now use warm yellow (`#e5c890` in Frappé); queue errors remain red. Wide/compact regression tests assert exact colors and state preservation.
- Re-recorded the isolated native Kitty walkthrough, logging only the automation's own 39 submitted key events/public query prefixes. `scripts/export-demo.py` scales native footage and label timestamps together to 2×, adding a small lower-right recording-only key badge. No global input hook, GUI keylogger, or Rex plugin/settings change. The reusable Rex/terminal idea and the limits of its inspected public APIs are documented in `docs/KEYCASTER.md`.
- Current promotional cut is exactly 28 seconds, H.264 1920×1080/30fps, silent. New native master and key log are `target/demo/ytui-kitty-v2-raw.*`; `target/demo/ytui-demo-2x.mp4` and the previous local video filenames contain the corrected cut. README GIF/poster and optional action captions were regenerated. Native search, key-badge, and Help frames were inspected; labels do not cover the app footer or modal. No thumbnail replacement/retouching was used.
- Verification: `task verify` passes: 185 OpenTUI tests / 1,286 assertions, 10 Rust tests, formatting, strict TS, Clippy, builds, and all three standalone PTY suites. Biome emits 29 warning-level complexity/hooks diagnostics and an existing React image test emits an act warning; Rust LSP diagnostics were not run. Exporter self-tests and an offline transparent-overlay encoding fixture validate speed/timing/expiration/XML escaping/duration. Native capture again passed 12 checks, one offline search replay, no player/network tools, unchanged public source/final demo state. Personal ytui library/config and Kitty config checksums remain unchanged. No uploads, pushes, installed-command replacements or publishing/settings writes.

## Lightweight dates, standard-padding removal, and dense results

- Search, linked-playlist previews, and public demo preparation now request yt-dlp's existing `youtubetab:approximate_date` option while remaining flat and bounded. Channel refresh already used the option. A shared strict decoder accepts provider timestamps, release/event timestamps, and real YYYYMMDD upload days; impossible/nonrepresentable values remain unknown. Projected per-video requests include the two previously omitted date fields without formats/subtitles/stream data.
- Optional `published_source` records approximate/upload-timestamp/upload-day/release-event provenance without a mandatory migration. Date/source merge atomically; coarse approximate refreshes cannot downgrade more precise or unknown-quality legacy dates. Unknown dates never come from titles, discovery times, or invented values. Current watched/saved/dismissed/liked/visit/import/playlist/note state and unknown fields are preserved. The PTY's previously flat fixture is now explicitly tagged approximate so its one-second refresh/order assertion matches this precision policy.
- Shared cached-image presentation removes only detected standard YouTube padding from known public-cache 480×360 images: fixed 45px top/bottom bands with conservative darkness/content evidence, tolerant of JPEG boundary bleed, yielding a 480×270 view. Other sizes, genuine full-frame 4:3, square/portrait, ambiguous/all-black frames, and true DeArrow images remain unchanged; no cover/stretch, new provider URL, raw-cache rewrite, or dependency. Reads are local/8-MiB bounded and cancellable. The component owns/disposes decoded images; a reviewer-found rapid A→pending B→A disposed-handle reuse was fixed with a liveness guard and regression before delivery.
- Result rows are four lines (previously six), with 16×4 thumbnails, two-line native Unicode titles and separate creator/date-duration lines. A shared row-height constant drives pagination and visible-thumbnail scope. Help still removes all native images and restores them from cache.
- Separate explicit live evidence: one public Vsauce search returned dates for 20/20 results; refreshed demo metadata returned dates for 12/12 selected public uploads. All were provider-relative estimates, marked `~`, not exact dates. Local presentation identified standard padding in all 12 original cached examples; raw pixels/files remain unchanged. These inputs do not establish universal service availability or that all source images can be cropped.
- Verification: `task verify` passes with 207 OpenTUI tests / 1,557 assertions, 10 Rust tests, formatting, strict TS, Clippy/builds, and all three standalone PTY suites. Biome reports 30 warning-level complexity/hooks diagnostics; an existing React image-test act warning remains. Rust LSP diagnostics were not run. Independent reviewer cleared the lifecycle fix. Actual Kitty previews and the new recording confirm populated approximate dates, unpadded larger detail images, denser search rows, Help hiding/restoration, and warm notices.
- Previous 28s/2×/1080p30 silent cut used 39 recorded-key events and the earlier three-channel sample; it was superseded by the current curated-channel refresh below. Capture again passed 12 checks with only one offline search replay; personal library/config/Kitty settings, raw public images, and final copied library are unchanged. No installed command replacement, uploads, pushes, or GitHub settings changes.


## Current demo sample refresh

- Replaced the previous Ali Abdaal/ThePrimeagen sample with the user-selected Vsauce, Casually Explained, and Kurzgesagt feeds; three creators were sufficient, so PewDiePie was not added. “kurgestaz” was interpreted as Kurzgesagt. Public handles resolved to Vsauce, Casually Explained, and Kurzgesagt – In a Nutshell.
- Explicitly fetched four current flat uploads and their thumbnails per creator into new isolated `target/demo-public-curated`; prior snapshots and existing state were not overwritten. All 12 have approximate provider dates. No video, audio, captions, cookies, or personal library were fetched.
- Rebuilt the native Kitty recording with 12 state/render checks, one offline Vsauce search replay, 47 event key badges, and local filtering on Casually Explained. Verified the Help image suppression/restoration, rendered the refreshed 28-second/1080p30 silent MP4, and regenerated the README GIF/poster, SRT, and block-mode fallback cast. Conservative padding detection cropped 9 of 12 cached thumbnails; the other three were left unchanged.
- `task build` and standalone cast/native previews passed. Current targets are `target/demo-public-curated`, `target/demo/ytui-kitty-v4-raw.*`, and `target/demo/ytui-demo-creators.mp4`; release aliases and public assets match the refreshed sample.
