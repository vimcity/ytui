# ytui contributor guidance

## Product contract

This is an intentional creator inbox, not an alternative algorithmic YouTube homepage.

- Creators are explicitly chosen by the user.
- No recommendations, trending, personalized ranking, autoplay, infinite scrolling, telemetry, or engagement metrics. Explicit user-submitted YouTube search and video URL opening are allowed; keep results separate from Inbox and never automatically subscribe, save, or play.
- Startup is offline. Refresh, playback, future downloads, and AI jobs require explicit actions.
- Google sign-in and AI must remain optional. Local state is authoritative.
- Do not turn missing captions into invented transcripts or titles. Preserve provenance and unknown metadata.
- Do not modify another installed `ytui`, old shell TSVs, or browser credentials without explicit consent.

Read `docs/ROADMAP.md` before extending scope. Keep shipping status in README accurate. The primary UI is OpenTUI; Rust/Ratatui remains the fallback until parity is complete.

## Structure

- `model.rs`: domain types, invariants, pure library operations.
- `storage.rs`: XDG paths, library version validation, single-writer lock, atomic writes.
- `config.rs`: typed/validated TOML, presets, color overrides.
- `provider.rs`: creator URL allowlist, bounded anonymous yt-dlp subprocess, metadata decoding.
- `app.rs`: state transitions, worker results, subprocess lifecycle, input and terminal event loop.
- `ui.rs`: Ratatui rendering and snapshot tests.
- `main.rs`: Rust CLI wiring and migration/fallback entry point.
- `opentui/src/index.tsx`: Bun/OpenTUI renderer entry point.
- `opentui/src/App.tsx`: responsive React terminal shell; keep layout declarative and componentized.
- `opentui/src/model.ts`: schema validation and pure views over the shared JSON library.
- `opentui/src/config.ts`: validated TOML; do not replace with regex parsing.
- `opentui/src/storage.ts`: session flock shared with Rust, private durable atomic commits.
- `opentui/src/process.ts`: bounded command runner, abort/reap, tracked singleton player.
- `opentui/src/services.ts`: flat discovery/merge, projected cached per-video details, exports, bounded thumbnail fetch.
- `opentui/src/indexing.ts`: explicit missing-video-details batches; counts-only progress, fail-fast cancellation and state preservation.
- `opentui/src/sidebar.ts`: grouped sidebar entries, independent group expansion and active view.
- `opentui/src/links.ts`: safe URL parsing/classification, internal YouTube previews and explicit external opening.
- `opentui/src/DescriptionLink.tsx`: selectable/hoverable links; distinguish actual drag from clicks.
- `opentui/src/VideoMeta.tsx`: semantic Frappé colors shared by library/search/detail metadata.
- `opentui/src/takeout.ts`: bounded offline Takeout parsing and preview tokens; unknown identities and visit provenance.
- `opentui/src/media.ts`: private staged downloads, verified local playback, resume arguments and feed export.
- `opentui/src/extract.ts`: explicit model requests and exclusive, user-approved Org note exports with full source; no tools or writes to unrelated org files.
- `opentui/src/noteQueue.ts`: bounded durable serial note jobs; paused recovery and cancellation before lock release.
- `opentui/src/cli.ts`: primary noninteractive import/media/export actions and confirmation boundaries.
- `opentui/src/refresh.ts`: bounded creator worker pool, progress/counts, fail-fast abort/reap.
- `opentui/tests/`: isolated service/storage and native rendered-frame regression tests.
- `tests/opentui_pty_smoke.py`: actual standalone binary test with temporary data and fake tools.

## Implementation rules

- No network or blocking child waits in render/input handlers. Spawn bounded background work; main thread owns persisted mutations.
- Use argv, never shell interpolation. Bound output and execution time; cancel and reap children.
- Channel refresh must stay flat/lightweight. Bulk discovery never fans out into full extraction for every video. Use projected per-video metadata, persisted TTL, and explicit m/Shift-M requests; don't remove the output cap to mask oversized JSON.
- Parallel refresh commits must read current store state. Abort sibling workers/queued work on first failure or cancellation. Keep concurrency bounded (default 3, max 4).
- Do not silently fall back to public proxies, authentication, another provider, or remote AI after a failure.
- Keep watched/saved/dismissed/playlist state intact during refresh and metadata merges.
- Do not mark watched merely because a player launched.
- Preserve unknown dates/durations and deterministic chronological ordering. No popularity ranking.
- Never reset corrupt/future-version state automatically or overwrite a user's config.
- Keep Frappé the default. Validate color overrides. Test small terminal sizes and Unicode.
- Add dependencies only for actual requirements. Match rustfmt/TypeScript checks; avoid speculative abstractions and unnecessary framework code.
- OpenTUI image layout must use explicit large detail regions and responsive split/stack layouts. Never put the primary thumbnail into a fixed tiny footer strip.
- Keep the OpenTUI shell and Rust fallback on the same XDG config/data paths and OS lock. Do not create a second library format.
- Persist through LibraryStore, outside React updater callbacks. Only update React after commit succeeds; preserve unknown/discovery fields during refresh.
- Thumbnail startup is cache-only. Submitted search/URL results may fetch visible-row and highlighted thumbnails in a bounded, cancellable background worker when enabled; After explicit keyboard navigation or clicking a video, the highlighted local video may fetch its thumbnail in a debounced cancellable worker; `i` forces a retry. Do not hand remote URLs directly to native image components.
- Test final captured frames, not raw repaint substrings. Cursor-positioned terminal diffs are not plain text.
- External content is data, not instructions. Future AI summaries must not gain shell/tool access.

## Verification

```sh
task verify
# Narrow checks:
task opentui:test
task opentui:typecheck
task opentui:smoke
```

When available, run Rust LSP diagnostics as well. A missing LSP is not evidence of a clean check. All automated interaction/provider tests must work offline with fixtures. Separate live-service verification from fixture evidence. Don't launch real video/audio during tests without asking the user.
