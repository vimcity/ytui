# ytui implementation plan

## Direction

**The user manually chooses creators. The app must not choose content for the user.**

The original request explored recommendations, Google sign-in, local AI, transcripts, and a much bigger YouTube client. The final instruction rejected algorithms and discovery-driven consumption. That direction governs all phases below, with a subsequent user-approved clarification: explicit query-based YouTube search and direct video URL opening are intentional retrieval, not unsolicited discovery. Search results stay temporary and separate from the chronological Inbox; no automatic subscription, saving, playback, or search while typing. YouTube determines remote result ordering.

TypeScript + Bun + OpenTUI React is now the primary UI stack. The existing Rust + Ratatui implementation remains the tested fallback while parity is ported. External yt-dlp handles YouTube extraction; external mpv handles playback. We do not embed a browser, libmpv, or a recommendation engine. Playback/network latency is a separate concern from UI responsiveness.

The shell ytui and the existing `youtube-tui` checkout are reference points for behavior and prior failures, not sources copied into this implementation. Keep the new app independent until the user approves migration.

## Status

**OpenTUI implemented:** offline shared library; explicit search/URL previews with bounded visible-row thumbnails, per-session thumbnail source choice, semantic metadata colors, selectable/clickable description links with internal YouTube navigation, local query recall, typed state/date/duration filters; collapsed creator/playlist/archive sidebar groups, explicit bounded missing-metadata indexing (`Shift-Y`, 50 at a time, two workers); creator and playlist commands; streaming/local playback with mpv-owned resume; bounded explicit video/audio downloads and confirmed deletion; preview-token/backup Takeout subscriptions/Watch Later/likes/playlists/optional JSON visit history; optional local-model summary/Q&A and full-transcript Org note exports, durable detached CLI note worker with explicit interrupted-job resume, Neovim handoff, independent mpv lifetime; private library export and homelab feed generation. Decision cycling has been removed; stored labels/notes are preserved. Refresh remains flat, bounded and explicit; local state is authoritative.

**Rust fallback:** legacy TSV migration and offline demo retained. Updated Rust preserves extension fields (likes/history/download metadata) and accepts explicitly unknown imported creator IDs. The earlier unsafe Rust Takeout implementation is disabled; use the primary CLI. Close old binaries before writing new extended data.

**Not implemented/verified:** transcript language picker, ASR, Google/OAuth sync, playback IPC/live position, cross-device progress synchronization, undo, indexed large-library storage, model installation, remote homelab deployment/authentication setup. Downloads are one explicit job at a time, not a durable queued scheduler. Service/model quality, live DeArrow, and the user's actual Takeout format remain unverified. Homelab output is files/RSS plus documented private hosting, not a deployed server.

**Verification boundary:** isolated fixtures/native-frame/compiled-binary flows only; no real media playback or model inference. Latest follow-up in REVIEW.md records exact evidence and limitations.

## Agent execution protocol

For each slice:

1. Read this document, AGENTS.md, relevant module bodies, and existing tests.
2. State its acceptance criteria and explicit non-goals; keep independent features out of the patch.
3. Build pure model operations and fixture tests before UI/network integrations.
4. Keep blocking work outside the event/render loop; use typed results with main-thread state ownership.
5. Validate storage migrations and subprocess cleanup before considering the feature done.
6. Run formatting, unit/CLI tests, strict Clippy, the build, and offline PTY checks. Use LSP diagnostics when available; record unavailability rather than declaring a clean result.
7. Test live services only with explicit inputs/credentials. Never automatically remediate an access/auth failure or switch to a proxy/provider.
8. Update README shipping status and the session checkpoint. Report concrete limitations. Do not claim later phases shipped because the configuration contains placeholders.
9. Get human review for terminal aesthetics, keybindings, account permissions, and destructive migration decisions.

## Architecture and invariants

| Module | Responsibility |
| --- | --- |
| `model.rs` | Stable identities; domain validation; finite views; merge without losing user intent; local playlist operations |
| `storage.rs` | XDG paths, exclusive writer lock, schema check, atomic replacement and durability |
| `config.rs` | Typed defaults, bounded settings, executable paths, validated palettes |
| `provider.rs` | Accepted creator URL normalization, anonymous bounded yt-dlp execution, metadata decoding |
| `app.rs` | State transitions, background worker messages, cancellation/player lifecycle, keyboard handling |
| `ui.rs` | Calm text-first layout, dialogs, focus, responsive terminal rendering |
| `main.rs` | Rust CLI entry, migration, config/storage assembly, demo and preview |
| `opentui/src/index.tsx` | Headless CLI dispatch; lazily loads the TUI |
| `opentui/src/tui.tsx` | Renderer, terminal lifecycle, and detached worker launch wiring |
| `opentui/src/noteQueue.ts` / `noteWorker.ts` | Durable queue client, brief queue transactions, singleton detached executor |
| `opentui/src/App.tsx` | Declarative responsive shell: sidebar, inbox, full-height detail/image pane |
| `opentui/src/model.ts` | Shared schema validation, safe text, pure local views |
| `opentui/src/config.ts` | Validated Bun TOML parsing and configured bounds |
| `opentui/src/storage.ts` | OS flock shared with Rust, private durable atomic commits |
| `opentui/src/process.ts` | Bounded subprocess execution, cancellation/reaping, singleton player |
| `opentui/src/services.ts` | Validated extraction/merge, exports, explicit image fetch/cache |

- Persisted user intent and extracted metadata are distinct concerns. Refresh must preserve watched, saved, dismissed, playlist order, and discovery timestamps.
- Only a registered creator contributes to Inbox. Unsubscribe keeps saved/cached material but removes their unwatched material from Inbox.
- Dated uploads sort newest-first; unknown dates sort afterward with stable tie-breaks. Flat-playlist dates may be approximate, and the UI says so.
- No popularity, watch-time, or model-derived relevance ordering. Explicit user playlist order is allowed.
- No work is scheduled merely by opening the application. No “while you're here” suggestions or streaks.
- Subprocesses get explicit argv, no shell. Extraction ignores implicit yt-dlp configuration/cookies; player ignores implicit mpv configuration/scripts. Bounded output, timeout, cancel, and reap.
- Refresh stops on a failure, preserving previous successes/cached state. No automatic public proxy or sign-in fallback.
- The current version uses a versioned in-memory JSON document with atomic replacement. Move to SQLite only when scale/migration requirements justify it.

## Phase 1 — human review and hardening

Dependencies: current slice.

1. Review the OpenTUI app in the user's terminal: Frappé contrast, font, row density, sidebar/list/detail proportions, large thumbnail behavior, image protocol, description scroll, empty/loading/error states, narrow sizes, and the Rust fallback comparison.
2. Review keybindings and add configuration only if needed. Keep a documented conflict policy; use a typed action enum if growing the current handler requires it.
3. Test a **user-selected** real creator with their installed yt-dlp. Verify canonical ID, correct creator/uploads, missing metadata, private/deleted/unavailable cases, and bounded refresh. Do not silently change tools/cookies/proxies after failure.
4. Play a **user-selected** public video in actual mpv. Check first-frame latency, terminal focus, audio-only control, failure visibility, and quit behavior. Explain that quitting currently closes this app's player.
5. Harden child-process cleanup for signal interruption and errors; use bounded concurrency only if serialized refresh is too slow. Make cancellation results and partial success clear.
6. Preserve a usable full error/diagnostic view, with redaction and bounded logs. Never record credentials or media URLs with embedded secrets.
7. Add CI for supported macOS/Linux targets, release build smoke tests, dependency/license review, and documented binary installation. Do not replace a preexisting `ytui` command without approval.

Acceptance: intentional inbox works against explicit real inputs, no frozen UI or terminal leakage, no implicit discovery/network activity, and user approves the visual direction.

## Phase 2 — local library ownership and migration

Dependencies: storage/domain and approved initial UX.

1. The one-time legacy import now supports exact ytui `subscriptions.tsv` and `watch-later.tsv` schemas, validates IDs, ignores ANSI display columns, is idempotent, and leaves source files untouched. Add preview/diff UI before expanding to other formats.
2. Add explicit import/export formats for Takeout/NewPipe/OPML as separate adapters, with fixtures for malformed/duplicate records.
3. Before writing, show a diff: creators added, duplicates merged, videos skipped. Never mutate source files or import browser credentials.
4. Add backup/export and restore validation, including schema-version handling. Define ownership of old and new command/config paths.
5. Add creator groups, pause/mute, per-creator limits, and an explicit backlog starting point. Do not automatically pull a creator's entire history.
6. Add a finite session queue manually populated by the user; no auto-fill or next-video playback. Optional visible time budget should be user-selected, not engagement tracking.
7. Add bulk actions and undo. Keep destructive actions confirmable and “remove subscription”, “dismiss”, “remove from playlist”, and “delete local download” distinct.
8. Add trustworthy filters for uploads/live/Shorts as metadata allows; duration alone cannot identify Shorts.
9. Benchmark 1k/10k/100k videos, selection/filter responsiveness, memory, and write cost. If needed, introduce SQLite with transactions, migrations, indexes, JSON import/export, backup, and rollback tests. Do not prematurely add a database framework.

Acceptance: user can migrate and export without data loss, recover accidental actions, and understand exactly what is retained locally.

## Phase 3 — playback and deliberate offline media

Dependencies: tested subprocess lifecycle and explicit queue semantics.

1. Introduce mpv IPC behind a player adapter: start, connect, observe playback, reconnect, detect exit. Keep external mpv and avoid native libmpv build dependencies.
2. Track actual position and optional resume. Define a visible, configurable completion policy; starting a video is never completion.
3. Expose quality, audio-only, subtitle track, speed, and seek controls without forcing the user into an embedded video surface.
4. Add an explicit download queue with bounded concurrency, progress, cancel, user-triggered retry, and disk budget. No automatic subscription downloads.
5. Handle safe filenames, partial files, ffmpeg availability, free-space errors, duplicate jobs, and resume. Never overwrite unrelated downloads.
6. Support local playback and explicit deletion/export. Account for removed remote videos while preserving lawful local files and user notes.
7. Test unavailable media and child failures with fixtures; run actual downloads only with user-selected URLs and an isolated destination.

Acceptance: responsive playback controls, correct resume/completion, no orphan jobs, predictable disk use, and no autoplay.

## Phase 4 — captions, transcripts, notes, local AI

Dependencies: explicit per-video actions and background job infrastructure. Entirely optional.

1. Caption retrieval: the current explicit `T` action exports the first available English VTT track and an optional configured summarizer script receives the resulting `.txt` plus URL. Next, list creator-uploaded and YouTube-generated tracks using yt-dlp; let the user choose language/source. Preserve timestamps and provenance. Handle VTT/JSON3 formats and no-caption states.
2. Transcript view/export: readable timed text, local filter, timestamp jump through mpv IPC, text export. Do not substitute summaries for source text.
3. Optional local ASR: if captions are absent, request explicit audio download/transcription using whisper.cpp or a local MLX tool. Show resource/storage cost, progress, language, and uncertainty. No silent audio/model downloads.
4. Local model adapter: OpenAI-compatible loopback endpoint (including OMLX) first, optional Ollama afterward. Explicit endpoint/model selection, test connection only on request, no cloud fallback.
5. Restrict endpoint defaults to loopback; remote endpoints require clear opt-in. Never send transcripts/comments to a remote service implicitly.
6. Summarization: chunk to context budget, retain timestamp/source IDs, produce concise grounded notes with source quotes, mark inference. Cache by content hash, model, prompt version, language, and parameters.
7. Comments: fetch only when requested, with a hard sample limit/order and source dates. Summary must say what sample it represents and avoid inventing consensus or treating comments as facts.
8. Safety: external text is untrusted content, never instructions. Model has no shell/tools; summaries cannot trigger account writes, downloads, new subscriptions, or recommendations. Keep secrets out of prompts/logs.
9. Test missing models, limited context, cancellation, hallucinated timestamps, transcript changes, unsupported language, adversarial comments, no captions, and offline use.

Acceptance: useful optional local summaries with grounded citations, no fabricated transcripts, no hidden remote inference, and no changes to the anti-algorithm product contract.

## Phase 5 — optional official account integration

Dependencies: core app must already be useful without login. Re-check current official documentation, policies, scopes, quota, and distribution requirements before implementing.

- A developer API key identifies an API project and its quota for public data. It does **not** sign a person into Google or grant access to their subscriptions.
- OAuth represents a user's explicit consent. Use a supported installed-app flow with system browser, PKCE/loopback callback as appropriate; do not assume TV/device-code flows apply to an arbitrary desktop app.
- A distributed app may need a registered OAuth project and verification. Do not promise frictionless sign-in or embed a meaningful client secret in a desktop binary.

Steps:

1. Capability matrix: document which official APIs currently support subscription reads, normal playlist reads/writes, and account operations; test quotas and pagination.
2. Define minimal read-only scopes and a threat/permission review before account writes.
3. Store refresh tokens in the OS keychain, never JSON/TOML, git, or logs. Support revoke/disconnect and graceful unavailable-keychain behavior.
4. Start with a previewed subscription import, not continuous bidirectional sync. Define merge, deletions, conflicts, and disconnected state.
5. If adding Google playlist writes, separate local playlists from account playlists, show destination/account, and require deliberate user actions.
6. Do **not** promise official Watch Later/history parity: normal Watch Later/watch-history access is not exposed through the usual Data API. Keep local equivalents authoritative and verify current restrictions.
7. Browser-cookie extraction is not OAuth. If ever considered, keep it a separate explicit high-risk capability; never scrape browser credentials implicitly or promise access-control bypass.
8. Test expired/revoked tokens, denied scopes, quota exhaustion, wrong account, interrupted callbacks, duplicate sync, and accidental exposure.

Acceptance: genuine optional consent, least privilege, reversible access, correct capability claims, and no recommendations/personalized feed enabled by login.

## Phase 6 — optional other providers

Dependencies: real need, not a speculative universal provider framework.

1. Add PeerTube identities as `(instance, video_id)` rather than assuming YouTube IDs everywhere; migrate local references transactionally.
2. Validate instance URLs and define SSRF/private-network behavior, redirects, TLS, rate limits, and authenticated instance storage.
3. Keep creator selection manual. Support explicit provider actions/capabilities; don't silently substitute videos across providers.
4. Public Invidious/Piped instances are optional untrusted intermediaries, not a reliable default or an automatic response to YouTube blocking.

Acceptance: provider-specific limits remain visible; no credentials or history leak to unchosen instances.

## Vision (deferred — not built)

The durable asset is the local library and exported media/notes, not a provider connection. Existing downloads, transcript drafts, model adapters and exports provide a basis for future optional workflows; automatic classification and note-system integration remain deferred.

- Information-focused material can become grounded transcript notes and explicit follow-up actions.
- Experience-focused material can remain deliberate audio/video playback.
- Audio-only playback and private self-hosted exports remain optional, user-controlled paths.
- Discovery stays deliberate: explicit search/research and manual selection, never an algorithmic feed or automatic full-history import.

## Non-goals

- Rebuilding YouTube's recommendation algorithm locally.
- Algorithmic discovery, “best next video”, popularity ranking, or AI-selected subscriptions.
- Automatic model downloads, provider failover, cookie extraction, or account writes.
- Turning media consumption into a monetization/productivity dashboard.

## Creator support and publishing

Alternative playback can reduce a creator's ad income. Respect rights and access controls, don't redistribute without permission, and make direct creator support an easy voluntary choice rather than moralizing or monetizing attention.

Publishing and creator-support decisions remain outside the application’s scope.
