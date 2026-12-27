#!/usr/bin/env python3
"""Offline primary-binary import, downloads, notes, playlist and homelab flow."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

import pty_session as pty_smoke
from pty_session import Session, write_executable
from terminal_frame import frame

ROOT = Path(__file__).resolve().parents[1]
BINARY = ROOT / "target/release/ytui-opentui"


def main():
    pty_smoke.BINARY = BINARY
    with tempfile.TemporaryDirectory(prefix="ytui-library-smoke-") as directory:
        home = Path(directory)
        data = home / "data/ytui"
        config = home / "config/ytui"
        data.mkdir(parents=True)
        config.mkdir(parents=True)
        os.environ["XDG_DATA_HOME"] = str(data.parent)
        os.environ["XDG_CONFIG_HOME"] = str(config.parent)
        takeout = home / "Takeout/YouTube and YouTube Music"
        (takeout / "playlists").mkdir(parents=True)
        (takeout / "history").mkdir()
        (takeout / "playlists/Watch later-videos.csv").write_text("Video ID,Time Added\nabcdefghijk,2025-01-01T00:00:00Z\n")
        (takeout / "playlists/Liked videos-videos.csv").write_text("Video ID,Time Added\nlmnopqrstuv,2025-01-01T00:00:00Z\n")
        (takeout / "history/watch-history.json").write_text(json.dumps([{"title": "Watched Fixture source", "titleUrl": "https://www.youtube.com/watch?v=abcdefghijk", "time": "2025-01-01T00:00:00Z"}]))
        downloader = home / "fake downloader"
        player = home / "fake player"
        curl = home / "fake model"
        player_args = home / "player-args"
        write_executable(downloader, """
import sys
from pathlib import Path
args = sys.argv[1:]
if '--print' in args:
    import json
    from urllib.parse import urlparse, parse_qs
    video_id = parse_qs(urlparse(args[-1]).query)['v'][0]
    print(json.dumps({'id': video_id, 'channel_id': 'UC0000000000000000000003', 'channel': 'Fixture creator', 'title': 'Resolved fixture', 'duration': 123}))
    sys.exit(0)
output = args[args.index('--output') + 1].replace('%(ext)s', 'mp4')
Path(output).write_bytes(b'fixture media, not actual video/audio')
print('download:100%')
""")
        write_executable(player, f"import sys,json\nfrom pathlib import Path\nPath({str(player_args)!r}).write_text(json.dumps(sys.argv[1:]))\nprint('fixture local player',file=sys.stderr)\nsys.exit(7)\n")
        write_executable(curl, "import json\nprint(json.dumps({'choices':[{'message':{'content':'Source fact [L1].'}}]}))\n")
        (config / "config.toml").write_text(f"yt_dlp={json.dumps(str(downloader))}\nmpv={json.dumps(str(player))}\ncurl={json.dumps(str(curl))}\nthumbnail_mode='off'\nnotes_directory={json.dumps(str(home / "Documents/org/yt-notes"))}\n[ai]\nendpoint='http://127.0.0.1:1234/v1'\nmodel='offline-fixture'\n")

        def cli(*args, ok=True):
            result = subprocess.run([str(BINARY), *args], text=True, capture_output=True, timeout=20)
            assert (result.returncode == 0) == ok, result.stderr + result.stdout
            return result

        args = ["--import-takeout", str(home / "Takeout"), "--history"]
        result = cli(*args)
        preview, _ = json.JSONDecoder().raw_decode(result.stdout)
        library_path = data / "library.json"
        assert not library_path.exists(), "preview persisted library"
        cli(*args, "--apply", "invalid", ok=False)
        assert not library_path.exists(), "bad token persisted library"
        cli(*args, "--apply", preview["confirmation"])
        library = lambda: json.loads(library_path.read_text())
        assert len(library()["videos"]) == 2
        assert library()["videos"][0]["channel_id"] == ""
        assert not any(v["watched"] for v in library()["videos"]), "history was interpreted as completion"
        assert any(v.get("liked") for v in library()["videos"])
        assert list(data.glob("library.backup-*.json"))
        indexed = cli("--index-metadata", "later", "--limit", "1")
        assert "abcdefghijk" not in indexed.stdout and "Resolved fixture" not in indexed.stdout, "metadata CLI leaked choices"
        assert library()["videos"][0]["title"] == "Resolved fixture"
        assert not library()["videos"][0]["watched"]
        assert not library()["channels"], "metadata lookup subscribed creator"
        cli("--download", "abcdefghijk")
        assert library()["videos"][0]["download"]["file"].endswith("media.mp4")
        (data / "transcripts").mkdir()
        (data / "transcripts/abcdefghijk.txt").write_text("A source fact.\n")
        cli("--summarize", "abcdefghijk")
        notes = home / "Documents/org/yt-notes"
        assert any("AI-generated draft" in p.read_text() for p in notes.glob("*.org"))
        cli("--ask", "abcdefghijk", "--question", "What is the source fact?")
        assert len(list(notes.glob("*.org"))) == 2
        cli("--export-feed", "https://home.test/ytui/")
        assert "<enclosure" in (data / "podcast.xml").read_text()
        app = Session([], home)
        try:
            app.send("4")
            app.send("p")
            app.send("new Art\r")
            app.wait(lambda: "Art" in library()["playlists"], "playlist created")
            app.send("p")
            app.send("add Art\r")
            app.wait(lambda: library()["playlists"]["Art"] == ["abcdefghijk"], "playlist membership saved")
            app.send("\r")
            app.wait(lambda: "fixture local player" in frame(app.output), "local player failure visible")
            argv = json.loads(player_args.read_text())
            assert argv[-1] == str(data / "downloads/abcdefghijk/media.mp4")
            assert "--resume-playback=yes" in argv
            assert not any(v["watched"] for v in library()["videos"])
            app.close()
        finally:
            app.cleanup()
        cli("--delete-download", "abcdefghijk", ok=False)
        cli("--delete-download", "abcdefghijk", "--apply", "abcdefghijk")
        assert not (data / "downloads/abcdefghijk").exists()
        assert "download" not in library()["videos"][0]
        print("OpenTUI library flow: preview/token/backup, likes/history, private metadata resolution, download, local resume argv, drafts, playlist editing, feed export, confirmed deletion passed")


if __name__ == "__main__":
    main()
