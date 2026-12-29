# ytui

A YouTube inbox for your terminal. Follow creators you choose and browse their uploads without recommendations, autoplay, or a Google account.

![Browsing the creator inbox in ytui](docs/assets/demo.gif)

## Install

You’ll need [Bun](https://bun.sh/) and [Task](https://taskfile.dev/), plus `yt-dlp` for YouTube and `mpv` for playback.

```sh
git clone https://github.com/vimcity/ytui.git
cd ytui
(cd opentui && bun install --frozen-lockfile)
task run
```

Run `task install` to put `ytui` in `~/.local/bin`.

## Get started

1. Press `p`, enter `subscribe https://www.youtube.com/@creator` with a channel you want to follow, and press Enter.
2. Press `Shift-R` to fetch uploads, `Enter` to play, or `s` to save for later.
3. Press `Ctrl-F` to search YouTube or `?` to see all shortcuts.

Your library stays on your machine. Startup is offline, and search results stay separate from your inbox.

Optional: [settings](config.example.toml) · `ytui --help` for Takeout import and other CLI commands.

[MIT](LICENSE)
