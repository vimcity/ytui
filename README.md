# ytui

**Your creators. Your pace.** A local-first YouTube inbox for the terminal. Follow creators you choose, browse their uploads, search when you want, and save videos for later—without recommendations or autoplay.

![ytui featuring Vsauce, Casually Explained, and Kurzgesagt](docs/assets/demo.gif)

*28-second native terminal demo. Uses a disposable library and public sample metadata; search replays cached results. No personal history or media playback. [Recording details](docs/DEMO.md).*

## Install

Requires [Bun](https://bun.sh/) and [Task](https://taskfile.dev/). yt-dlp enables search, refresh, captions, and downloads; mpv plays media. These are optional until you use those features.

```sh
git clone https://github.com/vimcity/ytui.git
cd ytui
(cd opentui && bun install --frozen-lockfile)
task run
```

The first install may need network access to populate Bun's package cache. The resulting standalone binary is `target/release/ytui-opentui`. `task install` opts in to installing a `ytui` command under `~/.local/bin`.

## Use

- `p`: follow a creator you choose
- `Shift-R`: refresh followed creators (explicit network action)
- `Ctrl-F`: search YouTube; results stay separate from your library
- `Enter`: play the selected video
- `s`: toggle Watch Later · `w`: mark watched
- `?`: show all shortcuts · `q`: quit

Startup is offline. Nothing auto-plays, follows, saves, or refreshes. Search ordering comes from YouTube. Dates are approximate when the provider only supplies estimates; missing dates stay unknown.

## What it includes

Creator inbox, Watch Later, playlists, local filters, Takeout import, explicit downloads, and optional transcript notes. AI notes require a separately configured model; missing captions are never invented. No Google sign-in is required.

## Docs

[Full usage and configuration](docs/USAGE.md) · [Roadmap](docs/ROADMAP.md) · [Demo provenance](docs/DEMO.md) · [Implementation review](docs/REVIEW.md)

## Develop

```sh
task verify
```

## Limits

No recommendations, autoplay, Google sync, ASR, or playback-progress sync. Explicit network actions contact YouTube/CDN providers. Local-first is not anonymity; downloads are not permission to redistribute. See [details](docs/USAGE.md#boundaries).

## License

[MIT](LICENSE). Original implementation; not a source-code fork of `youtube-tui`.
