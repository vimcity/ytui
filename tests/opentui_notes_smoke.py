#!/usr/bin/env python3
"""Offline compiled PTY: detached note worker, explicit pause/resume and handoffs."""
import json
import os
from pathlib import Path
import signal
import subprocess
import termios
import tempfile
import time

import pty_session as pty_smoke
from pty_session import Session, write_executable
from terminal_frame import frame

ROOT = Path(__file__).resolve().parents[1]


def wait_for(condition, description, timeout=10):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(.05)
    raise AssertionError(f"Timed out: {description}")


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def main():
    pty_smoke.BINARY = ROOT / "target/release/ytui-opentui"
    assert pty_smoke.BINARY.exists(), "Compile the OpenTUI binary before this test"
    sessions = []
    player_pid = None
    with tempfile.TemporaryDirectory(prefix="ytui-notes-smoke-") as temporary:
        home = Path(temporary)
        data = home / "data/ytui"
        config = home / "config/ytui"
        notes = home / "notes"
        (data / "transcripts").mkdir(parents=True)
        config.mkdir(parents=True)
        os.environ.update(XDG_DATA_HOME=str(data.parent), XDG_CONFIG_HOME=str(config.parent))
        videos = [{"id": vid, "channel_id": "UC0000000000000000000001", "channel": "Fixture creator", "title": f"Fixture video {i}", "duration": 10, "published": None, "watched": False, "later": False, "dismissed": False} for i, vid in enumerate(["abcdefghijk", "lmnopqrstuv"])]
        library = {"schema_version": 1, "channels": [{"id": "UC0000000000000000000001", "name": "Fixture creator", "url": "https://www.youtube.com/channel/UC0000000000000000000001", "refreshed_at": 0}], "videos": videos, "playlists": {}}
        path = data / "library.json"
        path.write_text(json.dumps(library))
        before = path.read_bytes()
        for video in videos:
            (data / "transcripts" / (video["id"] + ".txt")).write_text("A source fact.\n")
        calls = home / "model-calls.jsonl"
        slow = home / "slow"
        slow.touch()
        model = home / "fake-model"
        write_executable(model, f"""
import json,os,sys,time
from pathlib import Path
def log(event):
    with open({str(calls)!r}, 'a') as output:
        output.write(json.dumps({{'event':event, 'pid':os.getpid(), 'worker_pid':os.getppid()}}) + '\\n')
log('started')
deadline = time.monotonic() + 45
while Path({str(slow)!r}).exists():
    if time.monotonic() > deadline:
        sys.exit('fixture gate was not released')
    time.sleep(.05)
log('finished')
print(json.dumps({{'choices':[{{'message':{{'content':'Source fact [L1].'}}}}]}}))
""")
        player = home / "fake-player"
        pidfile = home / "player-pid"
        heartbeat = home / "player-heartbeat"
        write_executable(player, f"""
import os,time
from pathlib import Path
Path({str(pidfile)!r}).write_text(str(os.getpid()))
while True:
    os.write(2, b'fixture player still alive\\n')
    Path({str(heartbeat)!r}).write_text(str(time.time_ns()))
    time.sleep(.1)
""")
        editor_dir = home / "bin"
        editor_dir.mkdir()
        editor_args = home / "editor-args"
        editor_slow = home / "editor-slow"
        editor_pidfile = home / "editor-pid"
        write_executable(editor_dir / "nvim", f"import json,os,sys,time\nfrom pathlib import Path\nPath({str(editor_pidfile)!r}).write_text(str(os.getpid()))\nPath({str(editor_args)!r}).write_text(json.dumps(sys.argv[1:]))\nif Path({str(editor_slow)!r}).exists(): time.sleep(30)\n")
        os.environ["PATH"] = str(editor_dir) + os.pathsep + os.environ["PATH"]
        (config / "config.toml").write_text(f"mpv={json.dumps(str(player))}\ncurl={json.dumps(str(model))}\nyt_dlp='/never-run'\nthumbnail_mode='off'\nnotes_directory={json.dumps(str(notes))}\n[ai]\nendpoint='http://127.0.0.1:1234/v1'\nmodel='fixture'\n")

        def cli(*args):
            # These commands must also work while a TUI owns the library lock.
            result = subprocess.run([str(pty_smoke.BINARY), *args], env=dict(os.environ, HOME=str(home)), capture_output=True, text=True, timeout=5)
            assert result.returncode == 0, f"{args}: {result.stdout}\n{result.stderr}"
            return result.stdout

        def status():
            value = json.loads(cli("--notes-status"))
            assert isinstance(value["paused"], bool) and isinstance(value["workerRunning"], bool)
            assert isinstance(value["jobs"], list) and not value.get("error"), value
            return value

        def requests():
            if not calls.exists():
                return []
            return [entry for line in calls.read_text().splitlines() if (entry := json.loads(line))["event"] == "started"]

        def completed():
            value = status()
            return value["jobs"] and all(job["state"] == "done" for job in value["jobs"]) and not value["workerRunning"]

        def paused():
            value = status()
            return value["paused"] and not value["workerRunning"] and any(job["state"] == "pending" for job in value["jobs"]) and all(job["state"] != "running" for job in value["jobs"])

        def new_session():
            session = Session([], home)
            sessions.append(session)
            return session

        def check_startup_paused(session, count):
            session.wait(lambda: "J resume" in frame(session.output), "paused queue visible at startup")
            time.sleep(.4)
            session.drain()
            assert len(requests()) == count, "startup resumed a paused model job"
            assert paused(), "startup changed the explicit pause"

        def check_notes(jobs):
            for job in jobs:
                note_path = Path(job["path"])
                text = note_path.read_text()
                assert note_path.parent == notes
                assert "** Summary" in text and "** Source transcript" in text and "[L1] A source fact." in text
                assert f"https://www.youtube.com/watch?v={job['video']['id']}" in text
                expected = "complete" if job["kind"] == "summary" else "transcript only"
                assert f"Generation status: {expected}" in text

        try:
            first = new_session()
            first.send(" ")
            first.send("j")
            first.send(" ")
            first.wait(lambda: "2 selected" in frame(first.output), "batch selected")
            first.send("z")
            first.wait(lambda: len(requests()) == 1, "detached batch model started")
            initial_jobs = status()["jobs"]
            assert len(initial_jobs) == 2 and {job["state"] for job in initial_jobs} == {"running", "pending"}
            worker_pid = requests()[0]["worker_pid"]
            assert worker_pid != first.pid, "TUI still owns note execution"
            first.send("k")
            first.wait(lambda: "Fixture video 0" in frame(first.output), "browsing remains active")
            first.send("\r")
            first.wait(lambda: pidfile.exists(), "fake player started")
            player_pid = int(pidfile.read_text())
            started = time.monotonic()
            first.close()
            assert time.monotonic() - started < 3, "q waited for a gated detached model"
            running = status()
            assert not running["paused"] and running["workerRunning"], "q paused or cancelled the worker"
            assert alive(worker_pid) and alive(requests()[0]["pid"]), "detached work died with the TUI"
            previous_heartbeat = heartbeat.read_text()
            wait_for(lambda: heartbeat.read_text() != previous_heartbeat, "player continues after TUI quit")

            second = new_session()
            second.wait(lambda: "Notes 1 queued" in frame(second.output) and "1 active" in frame(second.output), "reopened TUI observes active worker")
            # An explicit competing worker and duplicate enqueue must return promptly,
            # not contend on the TUI library lock or execute a second copy.
            cli("--notes-worker")
            cli("--enqueue-summary", initial_jobs[0]["video"]["id"])
            time.sleep(.4)
            second.drain()
            assert len(requests()) == 1, "reopen or competing worker duplicated execution"
            assert status()["jobs"] == initial_jobs, "reopen rewrote active jobs"
            second.close()
            assert status()["workerRunning"] and alive(worker_pid)
            slow.unlink()
            wait_for(completed, "both notes complete without any TUI")
            assert len(requests()) == 2 and all(request["worker_pid"] == worker_pid for request in requests()), "batch was not executed once by the singleton worker"
            check_notes(status()["jobs"])
            preserved = {p: p.read_bytes() for p in notes.glob("*.org")}
            assert len(preserved) == 2
            assert path.read_bytes() == before, "detached notes changed the library"

            # K cancels only explicit queued work. A later startup remains offline
            # until J, and CLI pause/resume must work with the library lock held.
            third = new_session()
            slow.touch()
            count = len(requests())
            cli("--enqueue-summary", videos[0]["id"])
            third.wait(lambda: len(requests()) == count + 1, "CLI enqueue detaches while TUI holds library lock")
            cancelled_pid = requests()[-1]["pid"]
            third.send("K")
            third.wait(paused, "K cancels active worker and leaves pending job")
            wait_for(lambda: not alive(cancelled_pid), "K reaps the model child")
            assert any("Generation status: cancelled" in p.read_text() and "[L1] A source fact." in p.read_text() for p in notes.glob("*.org")), "pause lost the source transcript"
            third.close()

            fourth = new_session()
            count = len(requests())
            check_startup_paused(fourth, count)
            fourth.send("J")
            fourth.wait(lambda: len(requests()) == count + 1, "J explicitly resumes detached model")
            cancelled_pid = requests()[-1]["pid"]
            cli("--notes-pause")
            fourth.wait(paused, "CLI pause cancels worker while TUI holds library lock")
            wait_for(lambda: not alive(cancelled_pid), "CLI pause reaps model child")
            fourth.close()

            fifth = new_session()
            count = len(requests())
            check_startup_paused(fifth, count)
            cli("--notes-resume")
            fifth.wait(lambda: len(requests()) == count + 1, "CLI resume starts worker while TUI holds library lock")
            # Both transcript enqueue paths join the same serial worker without AI.
            job_count = len(status()["jobs"])
            cli("--enqueue-transcript", videos[1]["id"])
            fifth.send("t")
            fifth.wait(lambda: len(status()["jobs"]) == job_count + 2, "TUI and CLI transcript jobs queued")
            fifth.close()
            assert status()["workerRunning"], "q cancelled explicitly resumed work"
            slow.unlink()
            wait_for(completed, "resumed summary and transcript jobs finish detached")
            assert len(requests()) == count + 1, "transcript jobs unexpectedly invoked the model"
            check_notes(status()["jobs"])
            assert all(p.read_bytes() == content for p, content in preserved.items()), "resume replaced an existing note"
            assert path.read_bytes() == before, "pause/resume or transcript jobs changed the library"

            sixth = new_session()
            screen_entries = sixth.output.count(b"\x1b[?1049h")
            sixth.send("e")
            sixth.wait(lambda: editor_args.exists(), "explicit Neovim handoff")
            args = json.loads(editor_args.read_text())
            assert args[-2] == "--" and Path(args[-1]).is_file()
            sixth.wait(lambda: sixth.output.count(b"\x1b[?1049h") > screen_entries, "editor returned to TUI")
            slow.touch()
            count = len(requests())
            sixth.send("v")
            sixth.wait(lambda: "Ask about selected transcript" in frame(sixth.output), "question input opened")
            sixth.send("What is the source fact?")
            sixth.send("\r")
            sixth.wait(lambda: len(requests()) == count + 1, "foreground question started")
            question_pid = requests()[-1]["pid"]
            sixth.close()
            wait_for(lambda: not alive(question_pid), "quit reaps foreground question model")
            assert any("Question: What is the source fact?" in p.read_text() and "Generation status: cancelled" in p.read_text() and "[L1] A source fact." in p.read_text() for p in notes.glob("*.org")), "quit failed to preserve cancelled foreground question source"
            assert completed(), "foreground cancellation changed the detached queue"
            assert path.read_bytes() == before, "notes changed the library"
            assert alive(player_pid), "notes lifecycle stopped independent player"
            previous_heartbeat = heartbeat.read_text()
            wait_for(lambda: heartbeat.read_text() != previous_heartbeat, "independent player still makes progress")

            seventh = new_session()
            editor_slow.touch()
            editor_pidfile.unlink()
            seventh.send("e")
            seventh.wait(lambda: editor_pidfile.exists(), "editor running")
            editor_pid = int(editor_pidfile.read_text())
            os.kill(seventh.pid, signal.SIGTERM)
            exited = []

            def editor_shutdown():
                if not exited:
                    pid, result = os.waitpid(seventh.pid, os.WNOHANG)
                    if pid:
                        exited.append(result)
                return bool(exited)

            seventh.wait(editor_shutdown, "quit while editing")
            seventh.done = True
            try:
                assert os.waitstatus_to_exitcode(exited[0]) == 0
                attrs = termios.tcgetattr(seventh.fd)
                assert attrs[3] & termios.ECHO and attrs[3] & termios.ICANON
            finally:
                os.close(seventh.fd)
            wait_for(lambda: not alive(editor_pid), "Neovim child reaped on shutdown")
            cli("--export-library", str(home / "export.json"))
            assert path.read_bytes() == before, "note sessions changed library bytes"
            assert alive(player_pid)
            print("OpenTUI notes: detached singleton batch, offline reopen, explicit pause/resume, full source notes, editor handoff and independent player passed")
        finally:
            for session in sessions:
                try:
                    session.cleanup()
                except (ProcessLookupError, ChildProcessError):
                    pass
            # The test owns detached workers as well as PTYs. Pause normally first,
            # then clean up logged PIDs even if an assertion or CLI command failed.
            try:
                cli("--notes-pause")
                wait_for(lambda: not status()["workerRunning"], "cleanup worker exit", timeout=3)
            except (AssertionError, OSError, ValueError, subprocess.SubprocessError):
                pass
            owned = {request["pid"] for request in requests()}
            owned.update(request["worker_pid"] for request in requests() if request["worker_pid"] not in {session.pid for session in sessions})
            if pidfile.exists():
                owned.add(int(pidfile.read_text()))
            if editor_pidfile.exists():
                owned.add(int(editor_pidfile.read_text()))
            for pid in owned:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass


if __name__ == "__main__":
    main()
