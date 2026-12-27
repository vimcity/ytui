#!/usr/bin/env python3
"""Offline end-to-end tests through a real PTY, using fake yt-dlp and mpv."""

import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import signal
import struct
import sys
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
BINARY = ROOT / "target/debug/ytui"


class Session:
    def __init__(self, args, home):
        pid, fd = pty.fork()
        if pid == 0:
            env = dict(os.environ, TERM="xterm-256color", HOME=str(home))
            os.execve(str(BINARY), [str(BINARY), *args], env)
        self.pid = pid
        self.fd = fd
        self.output = bytearray()
        self.done = False
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 110, 0, 0))
        self.wait(lambda: b"ytui" in self.output, "first frame")

    def drain(self):
        while select.select([self.fd], [], [], 0)[0]:
            try:
                chunk = os.read(self.fd, 65536)
            except OSError as error:
                if error.errno == errno.EIO:
                    return
                raise
            if not chunk:
                return
            self.output.extend(chunk)

    def send(self, keys):
        os.write(self.fd, keys.encode())
        time.sleep(0.12)
        self.drain()

    def wait(self, condition, description, timeout=6):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            self.drain()
            if condition():
                return
            time.sleep(0.03)
        raise AssertionError(f"Timed out: {description}\n{self.output[-4000:]!r}")

    def close(self):
        self.send("q")
        end = time.monotonic() + 3
        while time.monotonic() < end:
            self.drain()
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                self.done = True
                assert os.waitstatus_to_exitcode(status) == 0, self.output[-3000:]
                self.drain()
                assert b"\x1b[?1049l" in self.output, "alternate screen not restored"
                attrs = termios.tcgetattr(self.fd)
                assert attrs[3] & termios.ECHO, "terminal echo not restored"
                assert attrs[3] & termios.ICANON, "canonical input not restored"
                os.close(self.fd)
                return
            time.sleep(0.03)
        raise AssertionError("UI did not quit promptly")

    def cleanup(self):
        if not self.done:
            os.kill(self.pid, signal.SIGKILL)
            os.waitpid(self.pid, 0)
            os.close(self.fd)
            self.done = True


def read_library(data):
    path = data / "library.json"
    return json.loads(path.read_text()) if path.exists() else None


def write_executable(path, source):
    path.write_text(f"#!{sys.executable}\n{source}")
    path.chmod(0o700)


def main():
    assert BINARY.exists(), "Run cargo build before this test"
    sessions = []
    with tempfile.TemporaryDirectory(prefix="ytui-smoke-") as temporary:
        home = Path(temporary)
        data = home / "data"
        calls = home / "calls.jsonl"
        player_calls = home / "player.jsonl"
        fail = home / "fail"
        slow = home / "slow"
        downloader = home / "fake yt-dlp"
        player = home / "fake mpv"
        curl = home / "fake curl"
        fixture = {
            "channel_id": "UC0000000000000000000001",
            "channel": "Fixture Studio",
            "entries": [
                {"id": "abcdefghijk", "title": "First intentional video", "duration": 120, "timestamp": 1700000000},
                {"id": "lmnopqrstuv", "title": "Second intentional video", "duration": None},
            ],
        }
        write_executable(downloader, f"""
import json, os, sys, time
from pathlib import Path
with open({str(calls)!r}, 'a') as log:
    log.write(json.dumps({{'args': sys.argv[1:], 'pid': os.getpid()}}) + '\\n')
if Path({str(slow)!r}).exists():
    time.sleep(60)
if Path({str(fail)!r}).exists():
    print('fixture failure: permission denied', file=sys.stderr)
    sys.exit(7)
print({json.dumps(fixture)!r})
""")
        write_executable(curl, """
import base64, sys
from pathlib import Path
output = sys.argv[sys.argv.index('--output') + 1]
Path(output).write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='))
""")
        write_executable(player, f"""
import json, sys, time
from pathlib import Path
with open({str(player_calls)!r}, 'a') as log:
    log.write(json.dumps(sys.argv[1:]) + '\\n')
if Path({str(slow)!r}).exists():
    time.sleep(60)
print('fixture player failure', file=sys.stderr)
sys.exit(7)
""")
        config = home / "config.toml"
        config.write_text(f"yt_dlp = {json.dumps(str(downloader))}\nmpv = {json.dumps(str(player))}\ncurl = {json.dumps(str(curl))}\nmetadata = 'fast'\nthumbnail_mode = 'url'\nimage_protocol = 'halfblocks'\n")
        args = ["--data-dir", str(data), "--config", str(config)]
        try:
            demo = Session(["--demo"], home)
            sessions.append(demo)
            demo.send("?jj\x1b/river\r\x1bts")
            demo.close()
            assert not (home / ".local/share/ytui").exists()
            assert not calls.exists(), "demo invoked the downloader"

            app = Session(args, home)
            sessions.append(app)
            assert not calls.exists(), "startup performed a network operation"
            app.send("a@fixture\r")
            app.wait(lambda: read_library(data) is not None, "creator persisted")
            library = read_library(data)
            assert len(library["channels"]) == 1
            assert len(library["videos"]) == 2
            call = json.loads(calls.read_text().splitlines()[0])["args"]
            assert "--ignore-config" in call and "--flat-playlist" in call
            assert call[-1] == "https://www.youtube.com/@fixture/videos"
            assert call[call.index("--playlist-end") + 1] == "15"
            app.wait(lambda: (data / "thumbnails/abcdefghijk-url.img").exists(), "thumbnail cached and decoded")

            app.send("s")
            app.wait(lambda: read_library(data)["videos"][0]["later"], "watch later persisted")
            app.send("w")
            app.wait(lambda: read_library(data)["videos"][0]["watched"], "watched persisted")
            app.send("nArt\r")
            app.wait(lambda: "Art" in read_library(data)["playlists"], "playlist created")
            app.send("R\x15Handmade\r")
            app.wait(lambda: "Handmade" in read_library(data)["playlists"], "playlist renamed")
            app.send("4pHandmade\rjpHandmade\r")
            app.wait(lambda: len(read_library(data)["playlists"]["Handmade"]) == 2, "playlist membership")
            app.send("\tG\tJ")
            app.wait(lambda: read_library(data)["playlists"]["Handmade"] == ["lmnopqrstuv", "abcdefghijk"], "playlist reordered")
            app.send("x")
            app.wait(lambda: read_library(data)["playlists"]["Handmade"] == ["lmnopqrstuv"], "playlist item removed")
            app.send("Dwrong\r")
            assert "Handmade" in read_library(data)["playlists"], "delete lacked confirmation"
            app.send("\x15delete\r")
            app.wait(lambda: "Handmade" not in read_library(data)["playlists"], "playlist deleted")
            assert len(read_library(data)["videos"]) == 2, "playlist delete removed videos"

            before = (data / "library.json").read_bytes()
            fail.touch()
            app.send("r")
            app.wait(lambda: b"fixture failure" in app.output, "refresh error visible")
            assert (data / "library.json").read_bytes() == before, "failed refresh changed cached state"
            app.send("\r")
            app.wait(lambda: b"fixture player failure" in app.output, "player failure visible")
            assert (data / "library.json").read_bytes() == before, "launch marked a video watched"
            playback = json.loads(player_calls.read_text().splitlines()[0])
            assert "--no-config" in playback
            assert "--ytdl-raw-options=ignore-config=" in playback
            assert playback[-1] == "https://www.youtube.com/watch?v=lmnopqrstuv"
            slow.touch()
            app.send("A")
            app.wait(lambda: len(player_calls.read_text().splitlines()) == 2, "audio-only player started")
            audio = json.loads(player_calls.read_text().splitlines()[-1])
            assert "--no-video" in audio
            app.send("X")
            app.wait(lambda: b"watched state kept" in app.output, "audio player stopped")
            assert (data / "library.json").read_bytes() == before
            app.close()

            call_count = len(calls.read_text().splitlines())
            reopened = Session(args, home)
            sessions.append(reopened)
            time.sleep(0.2)
            assert len(calls.read_text().splitlines()) == call_count, "reopen refreshed automatically"
            reopened.close()

            fail.unlink()
            slow.touch()
            cancelled = Session(args, home)
            sessions.append(cancelled)
            cancelled.send("r")
            cancelled.wait(lambda: len(calls.read_text().splitlines()) > call_count, "slow refresh started")
            child_pid = json.loads(calls.read_text().splitlines()[-1])["pid"]
            cancelled.close()
            try:
                os.kill(child_pid, 0)
            except ProcessLookupError:
                pass
            else:
                raise AssertionError("downloader process survived quitting")
            assert (data / "library.json").read_bytes() == before
            print("PTY smoke: demo, add, persistence, playlists, failures, restart, cancellation, terminal cleanup passed")
        finally:
            for session in sessions:
                session.cleanup()


if __name__ == "__main__":
    main()
