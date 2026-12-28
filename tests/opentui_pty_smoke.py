#!/usr/bin/env python3
"""Offline regression checks against the actual compiled OpenTUI binary."""

import json
import os
from pathlib import Path
import tempfile

import pty_session as pty_smoke
from pty_session import Session, write_executable
from terminal_frame import frame

ROOT = Path(__file__).resolve().parents[1]
pty_smoke.BINARY = ROOT / "target/release/ytui-opentui"


def main():
    assert pty_smoke.BINARY.exists(), "Run task opentui:build first"
    sessions = []
    with tempfile.TemporaryDirectory(prefix="ytui-opentui-review-") as directory:
        home = Path(directory)
        config_dir = home / "config/ytui"
        data_dir = home / "data/ytui"
        config_dir.mkdir(parents=True)
        data_dir.mkdir(parents=True)
        os.environ["XDG_CONFIG_HOME"] = str(config_dir.parent)
        os.environ["XDG_DATA_HOME"] = str(data_dir.parent)
        calls = home / "calls"
        slow = home / "slow"
        tool = home / "fake downloader"
        player = home / "fake player"
        curl = home / "fake curl"
        thumbnail_calls = home / "thumbnail calls"
        library_path = data_dir / "library.json"
        library = {
            "schema_version": 1,
            "channels": [
                {"id": "UC0000000000000000000001", "name": "Alpha", "url": "https://youtube.com/@alpha/videos", "refreshed_at": 0},
                {"id": "UC0000000000000000000002", "name": "Beta", "url": "https://youtube.com/@beta/videos", "refreshed_at": 0},
            ],
            "videos": [{
                "id": "abcdefghijk", "channel_id": "UC0000000000000000000001", "channel": "Alpha", "title": "Existing video", "duration": 62,
                "published": 1700000000, "published_source": "approximate", "discovered_at": 123, "watched": False, "later": False, "dismissed": False, "custom_note": "preserve",
            }],
            "playlists": {},
        }
        library_path.write_text(json.dumps(library))
        write_executable(tool, f"""
import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
with open({str(calls)!r}, 'a') as log:
    log.write(json.dumps({{'args': args, 'pid': os.getpid()}}) + '\\n')
if Path({str(slow)!r}).exists():
    time.sleep(60)
if '--write-subs' in args:
    output = args[args.index('--output') + 1].replace('%(ext)s', 'en.vtt')
    Path(output).write_text('WEBVTT\\n\\n00:00:00.000 --> 00:00:01.000\\nFixture transcript\\n')
elif args[-1].startswith('ytsearch'):
    print(json.dumps({{'entries': [{{'id':'srch0000001','channel_id':'UC0000000000000000000003','channel':'Music creator','title':'Search music fixture'}}]}}))
elif '--print' in args and '--write-comments' not in args and '/watch?v=' in args[-1]:
    print(json.dumps({{'id':'linked00001','channel_id':'UC0000000000000000000003','channel':'URL creator','title':'Linked URL fixture'}}))
elif '--write-comments' in args:
    print(json.dumps({{'comments': [{{'author':'Fixture', 'text':'Useful comment', 'like_count':2}}]}}))
else:
    channel = args[-1].split('/channel/')[1].split('/')[0]
    print(json.dumps({{'channel_id':channel, 'channel':'Alpha', 'entries': [{{'id':'abcdefghijk','title':'Fetched fixture','duration':62,'timestamp':1700000001}},{{'id':'lmnopqrstuv','title':'Second fixture','timestamp':1700000000}}]}}))
""")
        write_executable(player, "import sys\nprint('fixture player failure', file=sys.stderr)\nsys.exit(7)\n")
        write_executable(curl, f"""
import base64, sys
from pathlib import Path
args = sys.argv[1:]
with open({str(thumbnail_calls)!r}, 'a') as log:
    log.write(args[-1] + '\\n')
Path(args[args.index('--output') + 1]).write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAAAFElEQVR4nGP436FEEmIY1TAoNAAAc2PvEfXBziwAAAAASUVORK5CYII='))
""")
        (config_dir / "config.toml").write_text(f"yt_dlp = {json.dumps(str(tool))}\nmpv = {json.dumps(str(player))}\ncurl = {json.dumps(str(curl))}\nimage_protocol = 'blocks'\nnotes_directory = {json.dumps(str(home / "notes"))}\nmetadata = 'fast'\nthumbnail_mode = 'url'\n")

        def library_data():
            return json.loads(library_path.read_text())

        try:
            app = Session([], home)
            sessions.append(app)
            assert not calls.exists(), "startup fetched data"
            assert not thumbnail_calls.exists(), "startup fetched thumbnails"
            app.send("h")
            app.send("j")
            app.send("k")
            app.send("jjjjjjj\rjr")
            app.wait(lambda: len(library_data()["videos"]) == 2, "rapid creator navigation + refresh persisted")
            call = json.loads(calls.read_text().splitlines()[0])
            assert call["args"][-1] == "https://www.youtube.com/channel/UC0000000000000000000001/videos"
            assert library_data()["videos"][0]["discovered_at"] == 123
            assert library_data()["videos"][0]["custom_note"] == "preserve"
            app.send("\rs")
            app.wait(lambda: library_data()["videos"][0]["later"], "Watch Later persisted")
            app.send("w")
            app.wait(lambda: library_data()["videos"][0]["watched"], "watched persisted")
            before = library_path.read_bytes()
            app.send("\r")
            app.wait(lambda: "fixture player failure" in frame(app.output), "player failure visible")
            assert library_path.read_bytes() == before
            app.send("t")
            transcript = data_dir / "transcripts/abcdefghijk.txt"
            app.wait(transcript.exists, "transcript exported")
            assert "Fixture transcript" in transcript.read_text()
            app.send("c")
            comments = data_dir / "comments/abcdefghijk-comments.txt"
            app.wait(comments.exists, "comments exported")
            assert "Useful comment" in comments.read_text()
            slow.touch()
            count = len(calls.read_text().splitlines())
            app.send("r")
            app.wait(lambda: len(calls.read_text().splitlines()) > count, "slow job started")
            child = json.loads(calls.read_text().splitlines()[-1])["pid"]
            app.send("\x1b")
            app.wait(lambda: "Job cancelled" in frame(app.output), "cancel visible")
            try:
                os.kill(child, 0)
            except ProcessLookupError:
                pass
            else:
                raise AssertionError("downloader survived cancellation")
            assert library_path.read_bytes() == before
            slow.unlink()
            count = len(calls.read_text().splitlines())
            app.send("\x06")
            app.send("quiet focus music")
            assert len(calls.read_text().splitlines()) == count, "typing triggered remote search"
            app.send("\r")
            app.wait(lambda: "Search music fixture" in frame(app.output), "search results visible")
            app.wait(lambda: (data_dir / "thumbnails/srch0000001-url.img").exists(), "search thumbnail cached automatically")
            app.wait(lambda: "█" in frame(app.output), "search thumbnail rendered")
            assert thumbnail_calls.read_text().splitlines().count("https://i.ytimg.com/vi/srch0000001/hqdefault.jpg") == 1
            assert library_path.read_bytes() == before, "search persisted temporary results"
            app.send("s")
            app.wait(lambda: any(v["id"] == "srch0000001" and v["later"] for v in library_data()["videos"]), "search result saved")
            assert len(library_data()["channels"]) == 2, "search subscribed creator"
            app.close()
            before = library_path.read_bytes()
            linked = Session(["https://youtu.be/linked00001?list=ignored"], home)
            sessions.append(linked)
            linked.wait(lambda: "Linked URL fixture" in frame(linked.output), "CLI URL preview visible")
            linked.wait(lambda: (data_dir / "thumbnails/linked00001-url.img").exists(), "CLI URL thumbnail cached automatically")
            linked.wait(lambda: "█" in frame(linked.output), "CLI URL thumbnail rendered")
            assert library_path.read_bytes() == before, "URL preview persisted video"
            call = json.loads(calls.read_text().splitlines()[-1])
            assert call["args"][-1] == "https://www.youtube.com/watch?v=linked00001"
            assert "--no-playlist" in call["args"]
            linked.close()
            print("OpenTUI PTY: rapid navigation, refresh, persistence, player error, captions/comments, cancel/reap, explicit search/save, CLI URL preview, automatic thumbnails, terminal restoration passed")
        finally:
            for session in sessions:
                session.cleanup()


if __name__ == "__main__":
    main()
