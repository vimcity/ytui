"""Shared PTY helpers for compiled OpenTUI smoke tests."""

import errno
import fcntl
import os
from pathlib import Path
import pty
import select
import signal
import struct
import sys
import termios
import time

BINARY = Path(__file__).resolve().parents[1] / "target/release/ytui-opentui"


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


def write_executable(path, source):
    path.write_text(f"#!{sys.executable}\n{source}")
    path.chmod(0o700)
