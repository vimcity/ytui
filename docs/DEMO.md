# Native Kitty demo

The promotional MP4, GIF, and screenshot now come from **screen-recording a dedicated Kitty window with `image_protocol = "kitty"`**. They preserve real image graphics—not a block-character approximation. Only that window was captured, not the desktop. The current **28-second cut runs at 2× speed** and is silent. A recent-key badge on the right shows the recorder’s own submitted keys; it is added during export, not a global input logger or a shipped ytui widget.

![Actual Kitty window with real image graphics](assets/screenshot.png)

## Files

| File | Purpose |
| --- | --- |
| `target/demo/ytui-demo-refined.mp4` | Current dated, compact promotional video with key badge: H.264, 1920×1080, 30fps, 28 seconds |
| `target/demo/ytui-demo-2x.mp4` | Same current cut at the earlier filename |
| `target/demo/ytui-demo-kitty.mp4` | Same current cut at the previous local filename |
| `target/demo/ytui-demo.mp4` | Same corrected video at the original local filename |
| [`assets/demo.gif`](assets/demo.gif) | Native-video README preview, 1280 pixels wide |
| [`assets/screenshot.png`](assets/screenshot.png) | Native-video frame with the recording-only key badge, 1920×1080 |
| [`assets/demo.srt`](assets/demo.srt) | Optional action captions for the native video |
| `target/demo/ytui-kitty-v4-raw.mp4` | Native single-window master, 2514×1462 pixels for this capture |
| `target/demo/ytui-kitty-v4-raw.json` | Native capture audit and chapter timings |
| `target/demo/ytui-demo-creators.json` | Scaled key-badge intervals and chapter timings |
| [`assets/demo.cast`](assets/demo.cast) | **Separate text/block-mode companion**, not the source of the promotional video |

`target/` is ignored by Git. No video, cast, or screenshot has been uploaded externally. The text-only cast is regenerated from the same current sample snapshot; it deliberately uses block images for compatibility. Our pyte cast renderer does not render Kitty graphics, so **do not use its output to advertise native image quality**.

## What is real, and what is staged?

- **Actual app and graphics:** compiled OpenTUI app running in Kitty, native image protocol, keyboard navigation, save/removal persistence, search UI, unfollow confirmation, local filtering, and help. No thumbnail overlays, fabricated UI, or substituted images were composited onto the recording.
- **Public sample content:** four uploads each from [Vsauce](https://www.youtube.com/@Vsauce/videos), [Casually Explained](https://www.youtube.com/@CasuallyExplained/videos), and [Kurzgesagt](https://www.youtube.com/@kurzgesagt/videos). Metadata and thumbnails were fetched publicly on 2026-12-28. No video, audio, captions, cookies, credentials, or personal library were fetched.
- **Staged choices:** subscriptions and save/remove actions belong to a disposable demo library, not the user's real saved list or history.
- **Search replay:** the real app submits through `Ctrl-F`, but a local fixture extractor returns cached public Vsauce entries. This is not evidence of live search ordering or availability; normal live search uses YouTube's ordering.
- **Date provenance:** flat discovery/search now request yt-dlp’s provider-relative date estimates. All 12 current demo entries have supplied dates and sort chronologically in Inbox; estimates remain marked `~`. Explicit details also accept provider upload-day and release/event fields. Missing dates/descriptions remain unknown—nothing is inferred from titles or discovery time. A date-specific source tag prevents a later coarse refresh from downgrading a more precise cached date.
- **Thumbnail presentation:** the app detects the fixed black bands in standard 480×360 YouTube cached thumbnails and presents their central 480×270 image. Raw files remain unchanged. Full-frame 4:3, square/portrait, true DeArrow, and ambiguous images are not blindly cropped or stretched. Four-line result rows use 16×4 thumbnail regions, a two-line title, creator, and date/duration metadata.
- **Recording overlay:** 47 timestamped automation-owned key events produce the recent-key badge. Public query text is shown progressively; normal app content is not replaced. See [keycaster design and Rex investigation](KEYCASTER.md).
- **App corrections:** Help temporarily unmounts all native thumbnails, preventing image-protocol graphics from showing through it; closing Help restores cached images. Meaningful status notices use warm yellow, while queue errors remain red. These are real app changes, not video retouching.
- **Not demonstrated:** actual playback, downloads, Takeout import, captions, inference, or note exports.

Creator names and thumbnail artwork belong to their respective owners. Their appearance is not endorsement. The repository's MIT license does not relicense third-party artwork visible in the demo.

## Isolation and capture scope

`scripts/record-kitty.py` copies only the prepared public snapshot and thumbnail cache into a temporary `HOME` with separate XDG data/config/cache paths, working directory, and notes path. It uses a replay extractor, disabled player/network tools, and a restricted tool path. It does not inherit tokens or the personal shell environment.

Kitty launches as a **new instance** using `--config NONE`, a unique title, a private temporary control socket, and per-process overrides. No real Kitty settings are edited. Only this instance receives automated keys and is closed afterward. The script can be watched from its own Rex task tab without taking over the user's shell.

`scripts/capture-window.swift` uses ScreenCaptureKit's `desktopIndependentWindow` filter. It requires exactly one exact-title match owned by Kitty, disables system/microphone audio and the cursor, and never falls back to capturing a display. It checks existing screen-capture permission without requesting or changing it. The Swift helper initializes AppKit without presenting a window, waits for recording finalization, and supplies a readiness signal before navigation begins.

This is configuration/tool isolation, not an OS security sandbox. Final checks confirmed the actual personal ytui library, ytui config, and Kitty config were unchanged. The copied demo library returns to its starting state, the public source snapshot is unchanged, and the only external-tool invocation during recording is one offline search replay. No media plays. The recording tools do not replace an installed `ytui` command.

## Recreate the native recording (macOS 15+)

Requires Kitty/kitten, Python 3, Xcode command-line tools, and existing macOS screen-recording permission. If permission is unavailable, the helper fails; it does not enable permission or capture another way.

From the repository root:

```sh
# Only needed if the isolated public snapshot is not already prepared.
# Explicit network action: metadata and thumbnails for the three creators above.
(cd opentui && bun run scripts/demo-data.ts --fetch ../target/demo-public-curated)

task build
mkdir -p target/demo
xcrun swiftc -parse-as-library scripts/capture-window.swift -o target/demo/capture-window

# Choose new output paths: existing artifacts are not overwritten.
python3 scripts/record-kitty.py --snapshot target/demo-public-curated --preview --output target/demo/new-kitty-preview.png
python3 scripts/record-kitty.py --snapshot target/demo-public-curated --output target/demo/new-kitty-raw.mp4
```

The preview captures normal/Help/restored states using Kitty's native screenshot facility; the MP4 uses native macOS single-window capture. Review the preview before recording. A recording opens a disposable Kitty window and closes it afterward. No desktop-wide capture, actual playback, or provider requests occur during capture.

## Export the video and README assets

Keep the native master. `scripts/export-demo.py` applies 2× timing to the footage and key log together. It requires real automation `key_events` and will not fabricate them. It renders the key badge through SVG/rsvg and composites that transparent label layer onto the video; it does not require ffmpeg text/subtitle filters or a separate GUI app.

```sh
python3 scripts/export-demo.py \
  target/demo/ytui-kitty-v4-raw.mp4 target/demo/ytui-kitty-v4-raw.json \
  target/demo/new-2x-export.mp4 --speed 2
python3 scripts/export-demo.py --self-test
```

The default crop `2482:1350:16:96` was visually validated for this exact native master. It removes window chrome, preserves the entire app header/footer, and letterboxes without stretching. Inspect geometry and use `--crop` for other window sizes; the key badge's lower-right location is designed for this demo layout, not arbitrary apps. Use `--speed 1` for a real-time cut. The native master remains untouched.

For the preview and poster:

```sh
ffmpeg -i target/demo/ytui-demo-refined.mp4 \
  -filter_complex '[0:v]fps=6,scale=1280:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3' \
  -loop 0 target/demo/new-preview.gif
ffmpeg -ss 4.3 -i target/demo/ytui-demo-refined.mp4 -frames:v 1 target/demo/new-screenshot.png
```

GIF has palette/resolution limitations; use the MP4 to judge image quality. No voice or music was added. Captions are separate rather than burned in.

## Verification

- Native recording completed with **12 state/rendered-screen checks** and exactly one audited offline Vsauce search replay. No live network or media tool ran; the disposable library and public source snapshot match their starting states.
- Native Kitty frames were visually inspected: dates are populated, thumbnail black padding is removed, four-line search rows are compact, and Help remains image-free with cache-only restoration. The crop preserves header/footer and real image graphics.
- Separate, explicit public-provider checks returned dates for 20/20 Vsauce search results and 12/12 selected demo uploads with flat extraction; all were marked approximate. Local crop checks detected standard padding in 9 of 12 selected thumbnails; the other three stayed uncropped because their padding was ambiguous or absent. This is evidence for those inputs, not a guarantee that every provider result has dates or removable padding.
- `ffprobe`: H.264, 1920×1080, 30fps, exactly 28 seconds, one video stream and no audio. The native master contains only the chosen Kitty window; no desktop or unrelated window is present.
- Python syntax checks and the warning-free Swift build passed. Keycaster self-tests cover timestamp scaling, badge expiration, complete duration, XML escaping, and invalid input; an offline encoding fixture verifies transparent compositing and 2× speed. Personal library/config and Kitty config checksums were unchanged.
- `task verify` passes: 207 OpenTUI tests / 1,557 assertions, 10 Rust tests, formatting, typecheck, builds, Clippy, and all three standalone PTY suites. Biome still emits 30 warning-level complexity/hooks diagnostics, with an existing React image-test warning. Coverage includes date fallbacks/source precedence, detected padding and exact content pixels, four-line Unicode rows/pagination, safe rapid A→pending B→A image ownership, retry/help/error preservation, and yellow notices/red queue errors. Real Kitty screenshots confirm no thumbnail over Help and cache-only restoration afterward. Rust LSP diagnostics were not run.

The portable text-only recording remains available through `scripts/record-demo.py` and `scripts/render-cast.py` as a separate fallback. It cannot reproduce native Kitty graphics in our pyte pipeline. See the [launch kit](LAUNCH.md) for publishing copy; review before posting.
