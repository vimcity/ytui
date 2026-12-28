#!/usr/bin/env python3
"""Capture only a disposable Kitty window, preserving real Kitty image graphics.

Uses the public snapshot and offline tools from record-demo.py. The asciicast
remains a separate block-mode fallback; this promotional recording is native
window video, not a cast/pyte conversion. Requires macOS 15+, Kitty, and the
compiled scripts/capture-window.swift helper. Never records the desktop.
"""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("demo_helpers", ROOT / "scripts/record-demo.py")
helpers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helpers)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class Kitty:
    def __init__(self, socket, kitten, deadline):
        self.socket, self.kitten, self.deadline = socket, kitten, deadline
        self.window_id = None
        self.recording_started = None
        self.key_events = []

    def command(self, *args):
        require(time.monotonic() < self.deadline, "Kitty capture deadline exceeded")
        return subprocess.run(
            [self.kitten, "@", "--to", f"unix:{self.socket}", "--use-password", "never", *args],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5, check=True,
        ).stdout

    def screen(self):
        return self.command("get-text", "--match", f"id:{self.window_id}", "--extent", "screen")

    def send(self, text, display=None, action=None):
        # Only the automation's own submitted keys are logged, never global input.
        sent_at = time.monotonic()
        encoded = text.encode("unicode_escape").decode("ascii")
        self.command("send-text", "--match", f"id:{self.window_id}", "--", encoded)
        if self.recording_started is not None:
            keys = {"\r": "Enter", "\x1b": "Esc", "\x06": "Ctrl + F", " ": "Space"}
            actions = {
                "l": "Videos", "j": "Move down", "k": "Move up", "s": "Save",
                "2": "Watch Later", "d": "Remove", "\x1b": "Cancel / back",
                "\r": "Confirm", "1": "Inbox", "\x06": "Find on YouTube",
                "f": "Follow / unfollow", "/": "Local filter", "?": "Help",
            }
            self.key_events.append({
                "at": round(sent_at - self.recording_started, 4),
                "key": display if display is not None else keys.get(text, text),
                "action": action if action is not None else actions.get(text, "Type"),
            })

    def wait(self, predicate, label, timeout=5):
        end = min(self.deadline, time.monotonic() + timeout)
        while time.monotonic() < end:
            if predicate():
                return
            time.sleep(0.08)
        raise RuntimeError(f"Timed out: {label}")

    def screenshot(self, path):
        require(not path.exists(), f"Screenshot already exists: {path}")
        self.command("screenshot", "--match", f"id:{self.window_id}", str(path))
        require(path.is_file(), "Kitty did not produce a native screenshot")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=ROOT / "target/demo-public")
    parser.add_argument("--output", type=Path, default=ROOT / "target/demo/ytui-kitty-raw.mp4")
    parser.add_argument("--helper", type=Path, default=ROOT / "target/demo/capture-window")
    parser.add_argument("--preview", action="store_true", help="Validate native graphics and Help hide/restore with screenshots, no video")
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    require(not args.output.exists(), f"Output already exists: {args.output}")
    kitty, kitten = shutil.which("kitty"), shutil.which("kitten")
    require(kitty and kitten, "Kitty and kitten are required")
    binary = ROOT / "target/release/ytui-opentui"
    require(binary.is_file(), "Build the app first: task build")
    require(args.preview or args.helper.is_file(), "Compile scripts/capture-window.swift first")
    deadline = time.monotonic() + 100
    chapters = []
    checks = []
    capture = process = terminal = None
    completed = False
    with tempfile.TemporaryDirectory(prefix="ytui-kitty-public-") as temporary:
        home = Path(temporary)
        baseline, data, calls, env, source_hash = helpers.prepare(args.snapshot.resolve(), home, "Vsauce")
        config = home / "config/ytui/config.toml"
        config.write_text(config.read_text().replace("image_protocol = 'blocks'", "image_protocol = 'kitty'"))
        title = f"ytui-demo-{uuid.uuid4().hex[:12]}"
        socket = home / "control.sock"
        terminal = Kitty(socket, kitten, deadline)
        log_path = home / "kitty.log"
        ready = home / "recording-ready"
        try:
            with log_path.open("wb") as log:
                process = subprocess.Popen([
                    kitty, "--config", "NONE", "--listen-on", f"unix:{socket}", "--title", title,
                    "--override", "allow_remote_control=socket-only",
                    "--override", "remember_window_size=no",
                    "--override", "initial_window_width=144c",
                    "--override", "initial_window_height=36c",
                    "--override", "font_family=JetBrains Mono",
                    "--override", "font_size=14",
                    "--override", "background=#303446",
                    "--override", "window_padding_width=8",
                    "--override", "macos_titlebar_color=background",
                    "--override", "shell_integration=disabled",
                    "--directory", str(home), str(binary),
                ], cwd=home, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
            terminal.wait(socket.exists, "dedicated Kitty control socket", timeout=10)
            windows = json.loads(terminal.command("ls"))
            require(len(windows) == 1 and len(windows[0]["tabs"]) == 1
                    and len(windows[0]["tabs"][0]["windows"]) == 1,
                    "Expected exactly one disposable Kitty window")
            terminal.window_id = windows[0]["tabs"][0]["windows"][0]["id"]
            terminal.wait(lambda: "Inbox" in terminal.screen(), "real Kitty Inbox")
            require(not calls.exists(), "Startup unexpectedly invoked an external tool")
            # Give native image transmission/placement time to settle before recording.
            time.sleep(0.8)
            if args.preview:
                terminal.send("l")
                time.sleep(0.2)
                for _ in range(3):
                    terminal.send("j")
                    time.sleep(0.25)
                terminal.screenshot(args.output)
                terminal.send("?")
                terminal.wait(lambda: "Keyboard shortcuts" in terminal.screen(), "Help opened")
                time.sleep(0.3)
                terminal.screenshot(args.output.with_suffix(".help.png"))
                terminal.send("\x1b")
                terminal.wait(lambda: "Keyboard shortcuts" not in terminal.screen(), "Help closed")
                time.sleep(0.3)
                terminal.screenshot(args.output.with_suffix(".restored.png"))
                require(not calls.exists(), "Preview unexpectedly invoked a tool")
                print(f"Real Kitty graphics and modal hide/restore previews: {args.output}", flush=True)
                completed = True
                return
            capture_log = home / "capture.log"
            with capture_log.open("wb") as log:
                capture = subprocess.Popen([
                    str(args.helper.resolve()), "--title", title, "--output", str(args.output),
                    "--duration", "56", "--ready-file", str(ready),
                ], stdin=subprocess.DEVNULL, stdout=log, stderr=log)
            end = time.monotonic() + 12
            while not ready.exists() and time.monotonic() < end and capture.poll() is None:
                time.sleep(0.08)
            require(ready.exists(), f"Native single-window capture failed: {capture_log.read_text()[-3000:]}")
            started = time.monotonic()
            terminal.recording_started = started

            def at(seconds, text=None):
                require(time.monotonic() < deadline, "Kitty recording deadline exceeded")
                delay = started + seconds - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                if text is not None:
                    terminal.send(text)

            def phase(title):
                chapters.append({"start": round(time.monotonic() - started, 3), "title": title})

            def state():
                return json.loads((data / "library.json").read_text())

            def check(label, predicate):
                terminal.wait(predicate, label)
                checks.append(label)

            phase("Inbox and keyboard navigation")
            at(3, "l")
            for when in (4, 5.3, 6.6):
                at(when, "j")
            at(8, "s")
            check("saved exactly one video", lambda: sum(v["later"] for v in state()["videos"]) == 1)
            at(9)
            terminal.screenshot(args.output.with_suffix(".png"))
            at(10, "2")
            phase("Watch Later and confirmed removal")
            at(12, "d")
            check("remove prompt visible", lambda: "from Watch Later?" in terminal.screen())
            at(14, "\x1b")
            check("cancel preserved save", lambda: sum(v["later"] for v in state()["videos"]) == 1)
            at(15.3, "d")
            check("remove prompt reopened", lambda: "from Watch Later?" in terminal.screen())
            at(17, "\r")
            check("removal preserved other state", lambda: state() == baseline)
            at(20, "1")
            at(21, "\x06")
            phase("Explicit search; cached public Vsauce replay")
            check("search input visible", lambda: "Search YouTube" in terminal.screen())
            at(22)
            for index, char in enumerate("Vsauce", 1):
                terminal.send(char, display="Vsauce"[:index], action="Type query")
                time.sleep(0.16)
            require(not calls.exists(), "Typing unexpectedly invoked a tool")
            at(24, "\r")
            check("public search replay visible", lambda: "YouTube: Vsauce" in terminal.screen())
            at(27, "j")
            at(28, "k")
            at(30, "f")
            check("unfollow prompt visible", lambda: "Unfollow Vsauce?" in terminal.screen())
            at(32, "\x1b")
            check("unfollow cancellation preserved state", lambda: state() == baseline)
            at(34, "1")
            at(35, "/")
            check("filter input ready", lambda: "Filter videos" in terminal.screen())
            phase("Local filtering and keyboard help")
            for index, char in enumerate("Casually Explained", 1):
                terminal.send(char, display="Casually Explained"[:index], action="Type filter")
                time.sleep(0.13)
            at(38)
            check("Casually Explained local filter visible", lambda: "Filter: Casually Explained" in terminal.screen())
            at(41, "\x1b")
            at(43, "?")
            check("help visible", lambda: "Ctrl-F" in terminal.screen() and "Move around" in terminal.screen())
            at(45)
            terminal.screenshot(args.output.with_suffix(".help.png"))
            at(48, "\x1b")
            terminal.wait(lambda: "Keyboard shortcuts" not in terminal.screen(), "Help closed")
            at(49)
            terminal.screenshot(args.output.with_suffix(".restored.png"))
            at(50, "1")
            at(54.5)
            require(state() == baseline, "Demo library was not restored to its starting state")
            audit = [json.loads(line) for line in calls.read_text().splitlines()]
            require(len(audit) == 1 and audit[0]["tool"] == "yt-dlp"
                    and audit[0]["args"][-1] == "ytsearch20:Vsauce", f"Unexpected tools: {audit}")
            capture.wait(timeout=10)
            require(capture.returncode == 0 and args.output.is_file(),
                    f"Native recording failed: {capture_log.read_text()[-3000:]}")
            require(hashlib.sha256((args.snapshot / "library.json").read_bytes()).hexdigest() == source_hash,
                    "Public source snapshot changed")
            args.output.with_suffix(".json").write_text(json.dumps({
                "capture": "ScreenCaptureKit desktopIndependentWindow; Kitty image protocol",
                "audio": False, "desktop_captured": False, "search_replay": True,
                "checks": checks, "tool_calls": audit, "source_library_unchanged": True,
                "demo_library_restored": True, "chapters": chapters,
                "key_events": terminal.key_events,
            }, indent=2))
            completed = True
            print(f"Native Kitty window recording: {args.output} ({len(checks)} checks passed)", flush=True)
        finally:
            if capture and capture.poll() is None:
                capture.terminate()
                try:
                    capture.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    capture.kill()
                    capture.wait()
            if terminal and terminal.window_id is not None:
                try:
                    terminal.command("close-window", "--match", f"id:{terminal.window_id}")
                except (OSError, RuntimeError, subprocess.SubprocessError):
                    pass
            if process and process.poll() is None:
                try:
                    process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    try:
                        process.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
            if not completed:
                args.output.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, AssertionError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"record-kitty: {error}", file=sys.stderr)
        sys.exit(1)
