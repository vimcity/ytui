#!/usr/bin/env python3
"""Record the real OpenTUI binary in an isolated, offline 144×36 PTY.

Run after preparing target/demo-public/{library.json,thumbnails} and building:
  python scripts/record-demo.py --output docs/assets/demo.cast
Search is a fixture replay of matching public snapshot entries, NOT a live search.
Only terminal output is recorded. Captions/chapters are separate, never overlays.
"""

import argparse
import codecs
import errno
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT = 144, 36
MAX_BYTES = 32 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def load_frame_helper():
    spec = importlib.util.spec_from_file_location("terminal_frame", ROOT / "tests/terminal_frame.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.frame


def executable(path, source):
    path.write_text(f"#!{sys.executable}\n{source}")
    path.chmod(0o700)


def prepare(snapshot, home, query):
    """Copy only the explicitly supplied public library and its known cached images."""
    source = snapshot / "library.json"
    require(not source.is_symlink() and source.is_file(), "Missing regular public library.json")
    require(source.stat().st_size <= 2 * 1024 * 1024, "Public library exceeds 2 MiB")
    original = source.read_bytes()
    library = json.loads(original)
    require(library.get("schema_version") == 1, "Expected schema_version 1")
    videos = library["videos"]
    require(3 <= len(videos) <= 100, "Expected a small prepared public snapshot (3–100 videos)")
    require(all(re.fullmatch(r"[\w-]{11}", v["id"], re.ASCII) for v in videos), "Invalid video id")
    require(not any(v.get("later") for v in videos), "Prepared demo must start with empty Watch Later")
    followed = {c["id"] for c in library["channels"]}
    require(sum(v["channel_id"] in followed and not v.get("watched") and not v.get("dismissed")
                for v in videos) >= 3, "Demo needs three unwatched followed videos")
    matches = [v for v in videos if query.casefold() in f'{v["channel"]} {v["title"]}'.casefold()]
    require(matches, f"No public snapshot entries match {query!r}")
    require(all(v["channel_id"] in followed for v in matches), "Replay creators must already be followed")
    data = home / "data/ytui"
    config = home / "config/ytui"
    tools = home / "bin"
    for directory in (data / "thumbnails", config, tools, home / "cache", home / "tmp"):
        directory.mkdir(parents=True, exist_ok=True)
    (data / "library.json").write_bytes(original)
    total = 0
    require(not (snapshot / "thumbnails").is_symlink(), "Thumbnail directory must not be a symlink")
    for video in videos:
        name = f'{video["id"]}-url.img'
        image = snapshot / "thumbnails" / name
        require(image.is_file() and not image.is_symlink(), f"Missing regular cached thumbnail: {name}")
        total += image.stat().st_size
        require(image.stat().st_size <= 10 * 1024 * 1024 and total <= 100 * 1024 * 1024,
                "Public thumbnail cache exceeds recording bounds")
        shutil.copyfile(image, data / "thumbnails" / name)
    # Replay exact metadata, including unknown dates; never fill missing source fields.
    entries = [{**v, "timestamp": v.get("published")} for v in matches[:20]]
    (home / "search-replay.json").write_text(json.dumps({"entries": entries}))
    calls = home / "tool-calls.jsonl"
    replay = tools / "yt-dlp"
    executable(replay, f'''
import json, sys
from pathlib import Path
args = sys.argv[1:]
with Path({str(calls)!r}).open('a') as log:
    log.write(json.dumps({{"tool": "yt-dlp", "args": args}}) + '\\n')
if (args and args[-1] == {('ytsearch20:' + query)!r}
        and '--flat-playlist' in args and '--skip-download' in args
        and '--dump-single-json' in args):
    print(Path({str(home / "search-replay.json")!r}).read_text())
else:
    print('Offline demo: only the selected public search fixture is enabled.', file=sys.stderr)
    sys.exit(64)
''')
    denied = tools / "disabled-tool"
    executable(denied, f'''
import json, sys
from pathlib import Path
with Path({str(calls)!r}).open('a') as log:
    log.write(json.dumps({{"tool": Path(sys.argv[0]).name, "blocked": True}}) + '\\n')
print('Offline demo: network, media, and external tools are disabled.', file=sys.stderr)
sys.exit(64)
''')
    for name in ("curl", "mpv", "yt_dlp", "wget", "open", "xdg-open", "nvim", "ffmpeg", "python", "python3"):
        (tools / name).symlink_to(denied.name)
    (config / "config.toml").write_text(
        f"yt_dlp = {json.dumps(str(replay))}\n"
        f"mpv = {json.dumps(str(tools / 'mpv'))}\n"
        f"curl = {json.dumps(str(tools / 'curl'))}\n"
        "metadata = 'fast'\nthumbnail_mode = 'url'\nimage_protocol = 'blocks'\n"
        "theme = 'catppuccin-frappe'\ntimeout_seconds = 5\n"
        f"notes_directory = {json.dumps(str(home / 'notes'))}\n"
    )
    # No inherited tokens, proxy settings, user config, browser state, or personal PATH.
    env = {
        "HOME": str(home), "XDG_CONFIG_HOME": str(home / "config"),
        "XDG_DATA_HOME": str(home / "data"), "XDG_CACHE_HOME": str(home / "cache"),
        "TMPDIR": str(home / "tmp"), "PATH": str(tools), "TERM": "xterm-256color",
        "COLORTERM": "truecolor", "LANG": "en_US.UTF-8", "LC_CTYPE": "UTF-8",
        "TZ": "UTC", "BUN_INSTALL_CACHE_DIR": str(home / "cache/bun"),
        "NO_PROXY": "*", "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1",
    }
    return library, data, calls, env, hashlib.sha256(original).hexdigest()


class Recording:
    def __init__(self, binary, home, env, cast, deadline):
        self.cast = cast
        self.deadline = deadline
        self.started = time.monotonic()
        self.output = bytearray()
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")
        self.frame = load_frame_helper()
        self.fd = None
        self.pid = None
        self.status = None
        self.recording = True
        cast.write(json.dumps({"version": 2, "width": WIDTH, "height": HEIGHT,
                               "timestamp": int(time.time()),
                               "title": "ytui — real terminal, public snapshot, offline search replay",
                               "env": {"TERM": "xterm-256color", "COLORTERM": "truecolor"}}) + "\n")
        pid, fd = pty.fork()
        if pid == 0:
            try:
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))
                os.chdir(home)
                os.execve(str(binary), [str(binary)], env)
            except BaseException:
                os._exit(127)
        self.pid, self.fd = pid, fd
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

    def elapsed(self):
        return time.monotonic() - self.started

    def check_deadline(self):
        require(time.monotonic() < self.deadline, "Recording exceeded its 65-second wall-clock bound")

    def drain(self):
        self.check_deadline()
        while select.select([self.fd], [], [], 0)[0]:
            self.check_deadline()
            try:
                chunk = os.read(self.fd, 65536)
            except OSError as error:
                if error.errno == errno.EIO:
                    return
                raise
            if not chunk:
                return
            self.output.extend(chunk)
            require(len(self.output) <= MAX_BYTES, "Terminal output exceeds 32 MiB")
            text = self.decoder.decode(chunk)
            if self.recording and text:
                self.cast.write(json.dumps([round(self.elapsed(), 6), "o", text], ensure_ascii=False) + "\n")

    def screen(self):
        return self.frame(bytes(self.output), width=WIDTH, height=HEIGHT)

    def hold_until(self, offset):
        while self.elapsed() < offset:
            self.drain()
            time.sleep(min(0.015, max(0, offset - self.elapsed())))
        self.drain()

    def send(self, keys):
        self.check_deadline()
        os.write(self.fd, keys.encode())

    def wait(self, condition, description, timeout=1.5):
        end = min(time.monotonic() + timeout, self.deadline)
        while time.monotonic() < end:
            self.drain()
            if condition():
                return
            time.sleep(0.025)
        raise AssertionError(f"Timed out: {description}\nRendered frame:\n{self.screen()}")

    def stop(self):
        # Keep the published recording on Inbox, not the restored parent shell.
        self.recording = False
        if self.pid is None:
            return
        try:
            try:
                os.write(self.fd, b"q")
            except OSError:
                pass
            end = min(self.deadline, time.monotonic() + 1.2)
            while time.monotonic() < end:
                try:
                    while select.select([self.fd], [], [], 0)[0]:
                        if not os.read(self.fd, 65536):
                            break
                except OSError:
                    pass
                found, status = os.waitpid(self.pid, os.WNOHANG)
                if found:
                    self.status = os.waitstatus_to_exitcode(status)
                    break
                time.sleep(0.02)
        finally:
            # Kill the session group even after the leader exits, then reap the leader.
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(self.pid, sig)
                except ProcessLookupError:
                    pass
                if sig == signal.SIGTERM:
                    time.sleep(0.05)
            if self.status is None:
                _, status = os.waitpid(self.pid, 0)
                self.status = os.waitstatus_to_exitcode(status)
            os.close(self.fd)
            self.pid = None


def srt_time(seconds):
    milliseconds = round(seconds * 1000)
    hours, milliseconds = divmod(milliseconds, 3600000)
    minutes, milliseconds = divmod(milliseconds, 60000)
    seconds, milliseconds = divmod(milliseconds, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02},{milliseconds:03}"


def record(args):
    require(args.binary.is_file(), "Build target/release/ytui-opentui before recording")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    chapters_path = args.output.with_suffix(".chapters.json")
    srt_path = args.output.with_suffix(".srt")
    paths = [args.output, chapters_path] + ([] if args.no_srt else [srt_path])
    require(not any(p.exists() for p in paths), "Output exists; choose a new --output path")
    started = time.monotonic()
    deadline = started + 65
    chapters, checkpoints = [], []
    session = None
    created = []
    try:
        with tempfile.TemporaryDirectory(prefix="ytui-public-recording-") as directory:
            home = Path(directory)
            baseline, data, calls, env, source_hash = prepare(args.snapshot, home, args.query)
            local_query = (
                "Casually Explained"
                if any(video.get("channel") == "Casually Explained" for video in baseline["videos"])
                else args.query
            )
            library_path = data / "library.json"

            def state():
                return json.loads(library_path.read_text())

            def saved_ids():
                return [v["id"] for v in state()["videos"] if v["later"]]

            with args.output.open("x") as cast:
                created.append(args.output)
                session = Recording(args.binary, home, env, cast, deadline)
                try:
                    session.wait(lambda: "Inbox" in session.screen() and "ytui" in session.screen(),
                                 "real Inbox rendered", timeout=5)
                    base = session.elapsed()

                    def phase(title):
                        chapters.append({"start": round(session.elapsed(), 3), "title": title})

                    def at(seconds, keys=None):
                        session.hold_until(base + seconds)
                        if keys:
                            session.send(keys)

                    def check(label, predicate):
                        session.wait(predicate, label)
                        checkpoints.append({"at": round(session.elapsed(), 3), "check": label,
                                            "rendered_frame": session.screen()})

                    phase("Inbox · cached public videos · offline startup")
                    require(not calls.exists(), "Startup invoked an external tool")
                    at(3, "l")
                    phase("j / k · navigate the actual video list")
                    at(4, "j")
                    at(5.3, "j")
                    at(6.6, "j")
                    at(8, "s")
                    phase("s · save to Watch Later")
                    check("Saved state and rendered confirmation",
                          lambda: len(saved_ids()) == 1 and "Saved to Watch Later:" in session.screen())
                    saved_id = saved_ids()[0]
                    at(10, "2")
                    phase("2 · Watch Later")
                    at(12, "d")
                    phase("d · removal requires confirmation")
                    check("Removal confirmation rendered", lambda: "Enter confirm" in session.screen()
                          and "from Watch Later?" in session.screen())
                    at(14, "\x1b")
                    check("Esc cancels removal", lambda: saved_ids() == [saved_id]
                          and "Enter confirm" not in session.screen())
                    at(15.3, "d")
                    check("Removal prompt reopened", lambda: "from Watch Later?" in session.screen())
                    at(17, "\r")
                    phase("Enter · confirm removal from Watch Later")
                    check("Removal persisted and empty queue rendered", lambda: not saved_ids()
                          and "Watch Later is empty." in session.screen())
                    require(state() == baseline, "Save/remove changed unrelated library state")
                    at(20, "1")
                    at(21, "\x06")
                    phase("Ctrl-F · type an explicit search query")
                    at(22)
                    for char in args.query:
                        session.send(char)
                        session.hold_until(session.elapsed() + 0.18)
                    require(not calls.exists(), "Typing caused extraction before Enter")
                    at(24, "\r")
                    phase(f"{args.query} · public snapshot search replay (not live)")
                    check("Public search replay rendered", lambda: f"YouTube: {args.query}" in session.screen()
                          and "results" in session.screen())
                    require(state() == baseline, "Search changed persistent library state")
                    at(27, "j")
                    at(28, "k")
                    at(30, "f")
                    phase("f · unfollow confirmation · keep the creator")
                    check("Unfollow confirmation rendered", lambda: "Unfollow " in session.screen()
                          and "Enter confirm" in session.screen())
                    at(32, "\x1b")
                    check("Esc cancels unfollow", lambda: state()["channels"] == baseline["channels"]
                          and "Unfollow " not in session.screen())
                    at(34, "1")
                    at(35, "/")
                    session.wait(lambda: "Filter videos" in session.screen(), "local filter input rendered")
                    phase("/ · filter locally without a network request")
                    for char in local_query:
                        session.send(char)
                        session.hold_until(session.elapsed() + 0.16)
                    at(38)
                    check("Local filter rendered", lambda: f"Filter: {local_query}" in session.screen()
                          and "YouTube:" not in session.screen())
                    at(41, "\x1b")
                    at(43, "?")
                    phase("? · built-in keyboard help")
                    check("Help rendered", lambda: "Ctrl-F" in session.screen()
                          and "Move around" in session.screen())
                    at(48, "\x1b")
                    at(50, "1")
                    phase("Inbox · finish without playing or fetching media")
                    check("Finished on Inbox", lambda: "Inbox" in session.screen()
                          and "Move around" not in session.screen() and "YouTube:" not in session.screen())
                    at(54.5)
                    duration = round(session.elapsed(), 6)
                    cast.write(json.dumps([duration, "o", ""]) + "\n")
                    require(state() == baseline, "Final state differs from the untouched public snapshot")
                    tool_calls = [json.loads(line) for line in calls.read_text().splitlines()] if calls.exists() else []
                    require(len(tool_calls) == 1 and tool_calls[0]["tool"] == "yt-dlp"
                            and tool_calls[0]["args"][-1] == f"ytsearch20:{args.query}",
                            f"Unexpected tool invocation (network/media must remain disabled): {tool_calls!r}")
                finally:
                    session.stop()
                require(session.status == 0, f"OpenTUI did not exit cleanly: {session.status}")
            require(hashlib.sha256((args.snapshot / "library.json").read_bytes()).hexdigest() == source_hash,
                    "Source public library changed during recording")
        require(45 <= duration <= 65, "Recording duration outside 45–65 seconds")
        for index, chapter in enumerate(chapters):
            chapter["end"] = chapters[index + 1]["start"] if index + 1 < len(chapters) else duration
        metadata = {"width": WIDTH, "height": HEIGHT, "duration": duration,
                    "source_library_sha256": source_hash, "search_fixture_replay": True,
                    "query": args.query, "saved_then_removed_video": saved_id,
                    "source_library_unchanged": True, "final_library_matches_source": True,
                    "tool_calls": tool_calls, "chapters": chapters, "checkpoints": checkpoints}
        with chapters_path.open("x") as file:
            created.append(chapters_path)
            file.write(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
        if not args.no_srt:
            with srt_path.open("x") as file:
                created.append(srt_path)
                for index, chapter in enumerate(chapters, 1):
                    file.write(f'{index}\n{srt_time(chapter["start"])} --> {srt_time(chapter["end"])}\n'
                               f'{chapter["title"]}\n\n')
        print(f"Recorded {duration:.2f}s of actual terminal output: {args.output}")
        print(f"Rendered-frame/state checks: {len(checkpoints)}; search fixture replay, no live media/network.")
        print(f"Chapters: {chapters_path}" + ("" if args.no_srt else f"; captions: {srt_path}"))
    except BaseException:
        for path in created:
            path.unlink(missing_ok=True)
        raise


def self_test():
    """Offline helper checks; never starts the application or a demo recording."""
    frame = load_frame_helper()
    require("frame check" in frame(b"\x1b[2J\x1b[36;130Hframe check", width=144, height=36),
            "144×36 frame helper failed")
    require(srt_time(61.234) == "00:01:01,234", "SRT timestamp failed")
    with tempfile.TemporaryDirectory(prefix="ytui-recorder-test-") as directory:
        root = Path(directory)
        source = root / "public"
        (source / "thumbnails").mkdir(parents=True)
        videos = [{"id": f"test{i:07d}", "channel_id": "UC" + "x" * 22, "channel": "Vsauce",
                   "title": f"Test {i}", "published": None, "watched": False,
                   "dismissed": False, "later": False} for i in range(3)]
        library = {"schema_version": 1, "channels": [{"id": "UC" + "x" * 22}],
                   "videos": videos, "playlists": {}}
        (source / "library.json").write_text(json.dumps(library))
        for video in videos:
            (source / "thumbnails" / f'{video["id"]}-url.img').write_bytes(b"cached fixture")
        original = (source / "library.json").read_bytes()
        _, data, calls, env, _ = prepare(source, root / "home", "Vsauce")
        result = subprocess.run([str(root / "home/bin/yt-dlp"), "--flat-playlist", "--skip-download",
                                 "--dump-single-json", "ytsearch20:Vsauce"],
                                env=env, cwd=root / "home", capture_output=True, timeout=3, check=True)
        require(json.loads(result.stdout)["entries"][0]["timestamp"] is None, "Unknown date was invented")
        blocked = subprocess.run([str(root / "home/bin/curl")], env=env, capture_output=True, timeout=3)
        require(blocked.returncode == 64, "Network tool not blocked")
        require(len(calls.read_text().splitlines()) == 2, "Tool audit missing")
        require((source / "library.json").read_bytes() == original == (data / "library.json").read_bytes(),
                "Preparation mutated source")
        require(env["PATH"] == str(root / "home/bin"), "Personal PATH leaked")
    print("record-demo self-test: isolated copy, unknown dates, fixture replay, disabled tools, 144×36 frames, SRT passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--binary", type=Path, default=ROOT / "target/release/ytui-opentui")
    parser.add_argument("--snapshot", type=Path, default=ROOT / "target/demo-public")
    parser.add_argument("--output", type=Path, default=ROOT / "docs/assets/demo.cast")
    parser.add_argument("--query", default="Vsauce", help="1–12 ASCII letters/spaces matching public snapshot entries")
    parser.add_argument("--no-srt", action="store_true")
    parser.add_argument("--self-test", action="store_true", help="test helpers without launching the application")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    require(re.fullmatch(r"[A-Za-z][A-Za-z ]{0,11}", args.query), "Use a short public demo query")
    args.binary = args.binary.resolve()
    args.snapshot = args.snapshot.resolve()
    args.output = args.output.absolute()
    record(args)


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"record-demo: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("record-demo: interrupted; session reaped and partial outputs removed", file=sys.stderr)
        sys.exit(130)
