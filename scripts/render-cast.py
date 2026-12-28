#!/usr/bin/env python3
"""Rasterize actual asciicast terminal output, without slides or website overlays.

  uv run --with pyte python scripts/render-cast.py docs/assets/demo.cast docs/assets/demo.mp4

Requires pyte (via uv), installed rsvg-convert and ffmpeg. The PTY's ANSI stream is
interpreted by pyte, including truecolor and Unicode cell widths. Only visually
changed frames on a 24fps time grid are rasterized; concat durations preserve the
actual recording timeline. Captions remain optional external .srt files.
"""

import argparse
from collections import defaultdict
import html
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

try:
    import pyte
    from wcwidth import wcswidth
except ImportError:
    print("Use: uv run --with pyte python scripts/render-cast.py --help", file=sys.stderr)
    sys.exit(2)

BACKGROUND = "#303446"
FOREGROUND = "#c6d0f5"
ANSI = {
    "black": "#51576d", "red": "#e78284", "green": "#a6d189", "brown": "#e5c890",
    "yellow": "#e5c890", "blue": "#8caaee", "magenta": "#f4b8e4", "cyan": "#81c8be",
    "white": "#b5bfe2", "brightblack": "#626880", "brightred": "#e78284",
    "brightgreen": "#a6d189", "brightbrown": "#e5c890", "brightyellow": "#e5c890",
    "brightblue": "#8caaee", "brightmagenta": "#f4b8e4", "brightcyan": "#81c8be",
    "brightwhite": "#a5adce",
}
CELL_W, CELL_H = 12, 25
CANVAS_W, CANVAS_H = 1920, 1080


def require(condition, message):
    if not condition:
        raise ValueError(message)


def color(value, default):
    if value == "default":
        return default
    if value in ANSI:
        return ANSI[value]
    if re.fullmatch(r"[0-9a-fA-F]{6}", value):
        return "#" + value
    raise ValueError(f"Unsupported terminal color: {value!r}")


def rectangle(x, y, width, height, fill, opacity=1):
    return (f'<rect x="{x:g}" y="{y:g}" width="{width:g}" height="{height:g}" '
            f'fill="{fill}"' + (f' opacity="{opacity:g}"' if opacity != 1 else '') + '/>')


def block_shape(char, x, y, width, height, fill):
    """Paint Unicode blocks exactly on cell boundaries, avoiding font seams."""
    code = ord(char) if len(char) == 1 else 0
    if code == 0x2580:
        return rectangle(x, y, width, height / 2, fill)
    if 0x2581 <= code <= 0x2588:
        fraction = (code - 0x2580) / 8
        return rectangle(x, y + height * (1 - fraction), width, height * fraction, fill)
    if 0x2589 <= code <= 0x258F:
        return rectangle(x, y, width * (0x2590 - code) / 8, height, fill)
    if code == 0x2590:
        return rectangle(x + width / 2, y, width / 2, height, fill)
    if code == 0x2594:
        return rectangle(x, y, width, height / 8, fill)
    if code == 0x2595:
        return rectangle(x + width * 7 / 8, y, width / 8, height, fill)
    if 0x2591 <= code <= 0x2593:
        return rectangle(x, y, width, height, fill, (code - 0x2590) / 4)
    quadrants = {
        0x2596: (2,), 0x2597: (3,), 0x2598: (0,), 0x2599: (0, 2, 3),
        0x259A: (0, 3), 0x259B: (0, 1, 2), 0x259C: (0, 1, 3),
        0x259D: (1,), 0x259E: (1, 2), 0x259F: (1, 2, 3),
    }
    if code in quadrants:
        return ''.join(rectangle(x + (q % 2) * width / 2, y + (q // 2) * height / 2,
                                 width / 2, height / 2, fill) for q in quadrants[code])
    return None


def screen_cells(screen):
    # pyte has already handled cursor movement, erasures, combining marks and wide cells.
    return tuple(tuple(screen.buffer[y][x] for x in range(screen.columns)) for y in range(screen.lines))


def svg_frame(cells, font):
    rows, columns = len(cells), len(cells[0])
    terminal_w, terminal_h = columns * CELL_W, rows * CELL_H
    require(terminal_w <= CANVAS_W - 48 and terminal_h <= CANVAS_H - 48,
            "Terminal does not fit the 1920×1080 canvas")
    left, top = (CANVAS_W - terminal_w) / 2, (CANVAS_H - terminal_h) / 2
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{CANVAS_W}" height="{CANVAS_H}" '
             f'viewBox="0 0 {CANVAS_W} {CANVAS_H}">',
             rectangle(0, 0, CANVAS_W, CANVAS_H, "#232634"),
             # Subtle terminal frame and padding; no heading, logo, or surrounding UI.
             f'<rect x="{left - 17:g}" y="{top - 17:g}" width="{terminal_w + 34}" '
             f'height="{terminal_h + 34}" rx="10" fill="{BACKGROUND}" stroke="#414559"/>',
             f'<svg x="{left:g}" y="{top:g}" width="{terminal_w}" height="{terminal_h}" '
             f'viewBox="0 0 {terminal_w} {terminal_h}" overflow="hidden">',
             rectangle(0, 0, terminal_w, terminal_h, BACKGROUND)]
    backgrounds, glyphs = [], []
    for row, cells_row in enumerate(cells):
        for column, cell in enumerate(cells_row):
            if not cell.data:
                continue  # trailing half of a wide character
            x, y = column * CELL_W, row * CELL_H
            span = max(1, wcswidth(cell.data))
            span = min(span, columns - column)
            width = CELL_W * span
            fg, bg = color(cell.fg, FOREGROUND), color(cell.bg, BACKGROUND)
            if cell.reverse:
                fg, bg = bg, fg
            if bg != BACKGROUND:
                backgrounds.append(rectangle(x, y, width, CELL_H, bg))
            if cell.data == " " and not (cell.underscore or cell.strikethrough):
                continue
            shape = block_shape(cell.data, x, y, width, CELL_H, fg)
            if shape is not None:
                glyphs.append(shape)
            elif cell.data.strip():
                # XML 1.0 forbids several controls; they are not visible glyphs.
                text = ''.join(c for c in cell.data if ord(c) >= 32 and ord(c) not in (0xFFFE, 0xFFFF))
                if text:
                    glyphs.append(
                        f'<text x="{x:g}" y="{y + 19.5:g}" fill="{fg}" '
                        f'font-weight="{700 if cell.bold else 400}"'
                        + (' font-style="italic"' if cell.italics else '')
                        + f' textLength="{width}" lengthAdjust="spacingAndGlyphs">{html.escape(text)}</text>')
            if cell.underscore:
                glyphs.append(rectangle(x, y + CELL_H - 3, width, 1, fg))
            if cell.strikethrough:
                glyphs.append(rectangle(x, y + CELL_H / 2, width, 1, fg))
    parts.extend(backgrounds)
    parts.append(f'<g font-family="{html.escape(font, quote=True)}" font-size="20" '
                 'font-variant-ligatures="none" xml:space="preserve">')
    parts.extend(glyphs)
    parts.extend(['</g>', '</svg>', '</svg>'])
    return '\n'.join(parts)


def read_cast(path, fps, deadline):
    require(path.stat().st_size <= 64 * 1024 * 1024, "Cast exceeds 64 MiB")
    buckets = defaultdict(list)
    last_time = 0.0
    events = 0
    with path.open() as file:
        header = json.loads(file.readline())
        require(header.get("version") == 2, "Expected asciicast v2")
        require(header.get("width") == 144 and header.get("height") == 36,
                "Expected the actual 144×36 recording")
        for line in file:
            require(time.monotonic() < deadline, "Render deadline exceeded while reading cast")
            if not line.strip():
                continue
            event = json.loads(line)
            require(isinstance(event, list) and len(event) == 3, "Malformed asciicast event")
            timestamp, kind, data = event
            require(isinstance(timestamp, (int, float)) and math.isfinite(timestamp)
                    and last_time <= timestamp <= 65, "Invalid/non-monotonic timestamp or duration >65s")
            require(kind == "o" and isinstance(data, str), "Only output events are accepted (no input recording)")
            last_time = timestamp
            events += 1
            require(events <= 100000, "Cast exceeds 100000 output events")
            # Flush all output from the same video tick before testing for visual change.
            buckets[int(timestamp * fps)].append(data)
    require(events and last_time > 0, "Cast contains no timed output")
    return header, buckets, last_time


def run_bounded(argv, cwd, deadline, per_command=None):
    remaining = deadline - time.monotonic()
    require(remaining > 0, "Render exceeded its wall-clock deadline")
    timeout = min(remaining, per_command) if per_command else remaining
    process = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, start_new_session=True)
    try:
        _, errors = process.communicate(timeout=timeout)
        if process.returncode:
            raise RuntimeError(f"{Path(argv[0]).name} failed ({process.returncode}): "
                               + errors[-4000:].decode('utf-8', 'replace'))
    except BaseException:
        # Also cancel/reap ffmpeg/rsvg when interrupted, not just on subprocess timeout.
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.communicate(timeout=0.5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.communicate(timeout=1)
        raise


def make_frames(header, buckets, duration, fps, work, font, rsvg, deadline):
    screen = pyte.Screen(header["width"], header["height"])
    stream = pyte.Stream(screen)
    previous = None
    timeline = []
    # Preserve any initial blank interval and the final real terminal hold.
    for tick in sorted(set(buckets) | {0}):
        require(time.monotonic() < deadline, "Render exceeded its wall-clock deadline")
        for text in buckets.get(tick, ()):
            stream.feed(text)
        cells = screen_cells(screen)
        if cells == previous:
            continue
        name = f"frame-{len(timeline):05d}"
        (work / f"{name}.svg").write_text(svg_frame(cells, font))
        run_bounded([rsvg, "--format", "png", "--output", f"{name}.png", f"{name}.svg"],
                    work, deadline, per_command=12)
        timeline.append((tick / fps, name + ".png"))
        previous = cells
    require(timeline, "No terminal frames rendered")
    concat = []
    for index, (start, filename) in enumerate(timeline):
        end = timeline[index + 1][0] if index + 1 < len(timeline) else duration
        # A last update at exactly the end has no visible interval.
        if end > start:
            concat.extend([f"file '{filename}'", f"duration {end - start:.9f}"])
    # concat's final duration needs a repeated final filename to be honored.
    concat.append(f"file '{timeline[-1][1]}'")
    (work / "timeline.ffconcat").write_text("ffconcat version 1.0\n" + '\n'.join(concat) + '\n')
    return len(timeline)


def render(args):
    require(1 <= args.timeout <= 600, "--timeout must be 1–600 seconds")
    require(not args.output.exists(), "Output exists; choose another output path")
    require(args.output.suffix.lower() == ".mp4", "Output must be an .mp4 file")
    rsvg, ffmpeg = shutil.which("rsvg-convert"), shutil.which("ffmpeg")
    require(rsvg and ffmpeg, "Installed rsvg-convert and ffmpeg are required")
    deadline = time.monotonic() + args.timeout
    header, buckets, duration = read_cast(args.cast, 24, deadline)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ytui-cast-render-") as directory:
        work = Path(directory)
        frames = make_frames(header, buckets, duration, 24, work, args.font, rsvg, deadline)
        destination = work / "terminal.mp4"
        run_bounded([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
                     "-f", "concat", "-safe", "0", "-i", "timeline.ffconcat", "-t", f"{duration:.6f}",
                     "-vf", "fps=24", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                     "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(destination)], work, deadline)
        require(time.monotonic() < deadline, "Render exceeded its wall-clock deadline")
        # Exclusive destination creation prevents overwriting an existing artifact.
        try:
            with args.output.open("xb") as output, destination.open("rb") as source:
                shutil.copyfileobj(source, output)
        except BaseException:
            # Do not remove somebody else's file if exclusive open itself failed.
            if 'output' in locals():
                args.output.unlink(missing_ok=True)
            raise
    print(f"Rendered {frames} visual changes over {duration:.2f}s → {args.output}")
    print("1920×1080 · 24fps · silent MP4 · actual terminal only · captions not burned in")


def self_test():
    """Small temporary ANSI fixture; no app, network, or published demo artifact."""
    screen = pyte.Screen(144, 36)
    stream = pyte.Stream(screen)
    stream.feed("\x1b[2J\x1b[1;1H\x1b[38;2;17;34;51;48;2;68;85;102;1mA"
                "\x1b[7mB\x1b[0m界e\u0301\x1b[2;1H▀▄█▗")
    cells = screen_cells(screen)
    require(cells[0][0].fg == "112233" and cells[0][0].bg == "445566" and cells[0][0].bold,
            "pyte lost truecolor/bold")
    require(cells[0][2].data == "界" and cells[0][3].data == "" and cells[0][4].data == "é",
            "pyte lost wide/combining characters")
    svg = svg_frame(cells, "monospace")
    require('fill="#112233"' in svg and 'fill="#445566"' in svg and 'font-weight="700"' in svg,
            "SVG lost truecolor/reverse/bold")
    require('textLength="24"' in svg and 'height="12.5"' in svg, "SVG lost wide cell/block geometry")
    require(screen_cells(screen) == cells, "Unchanged screen incorrectly differs")
    with tempfile.TemporaryDirectory(prefix="ytui-cast-render-test-") as directory:
        work = Path(directory)
        path = work / "fixture.cast"
        path.write_text(json.dumps({"version": 2, "width": 144, "height": 36}) + '\n'
                        + json.dumps([0.01, "o", "\x1b[31mA"]) + '\n'
                        + json.dumps([0.02, "o", "B"]) + '\n'
                        + json.dumps([0.1, "o", "\x1b[1;1HAB"]) + '\n'
                        + json.dumps([1.0, "o", ""]) + '\n')
        deadline = time.monotonic() + 30
        header, buckets, duration = read_cast(path, 24, deadline)
        require(len(buckets[0]) == 2 and duration == 1, "Event tick/duration handling failed")
        rsvg = shutil.which("rsvg-convert")
        require(rsvg, "Self-test requires installed rsvg-convert")
        count = make_frames(header, buckets, duration, 24, work, "monospace", rsvg, deadline)
        require(count == 1, "Unchanged repaint produced an extra raster frame")
        require((work / "frame-00000.png").read_bytes().startswith(b'\x89PNG\r\n\x1a\n'), "PNG not produced")
        require("duration 1.000000000" in (work / "timeline.ffconcat").read_text(), "Final hold lost")
        ffmpeg = shutil.which("ffmpeg")
        require(ffmpeg, "Self-test requires installed ffmpeg")
        run_bounded([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
                     "-f", "concat", "-safe", "0", "-i", "timeline.ffconcat", "-t", "1", "-vf", "fps=24",
                     "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "test.mp4"],
                    work, deadline)
        require((work / "test.mp4").stat().st_size > 0, "MP4 not produced")
    print("render-cast self-test: pyte truecolor/reverse/bold, Unicode, blocks, visual dedup, timed PNG→MP4 passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("cast", type=Path, nargs="?")
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--font", default="JetBrains Mono, Menlo, DejaVu Sans Mono, monospace")
    parser.add_argument("--timeout", type=int, default=300, help="total render wall-clock bound (default: 300s)")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    if args.cast is None or args.output is None:
        parser.error("cast and output paths are required (unless --self-test)")
    args.cast = args.cast.resolve()
    args.output = args.output.absolute()
    render(args)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(f"render-cast: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("render-cast: interrupted; child processes reaped", file=sys.stderr)
        sys.exit(130)
