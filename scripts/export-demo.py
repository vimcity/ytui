#!/usr/bin/env python3
"""Export a faster native Kitty recording with its own automation-key overlay.

No global keyboard hook or app plugin: labels come only from record-kitty.py's
explicit key_events. The captured app imagery is unchanged except for a small
key badge in the otherwise unused lower-right area of this demo layout.
"""

import argparse
import html
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile


WIDTH, HEIGHT = 1920, 1080


def require(condition, message):
    if not condition:
        raise ValueError(message)


def key_spans(events, speed, duration):
    spans = []
    previous = -1
    for event in events:
        at = event.get("at")
        require(isinstance(at, (int, float)) and math.isfinite(at) and at >= previous,
                "Key event timestamps must be finite and monotonic")
        require(0 <= at <= duration * speed, "Key event outside recording")
        key, action = event.get("key"), event.get("action")
        require(isinstance(key, str) and isinstance(action, str)
                and 0 < len(key) <= 30 and len(action) <= 40
                and all(ord(char) >= 32 for char in key + action), "Invalid key label")
        start = at / speed
        if spans:
            spans[-1]["end"] = min(spans[-1]["end"], start)
        spans.append({"start": start, "end": min(duration, start + 1.1), "key": key, "action": action})
        previous = at
    return spans


def badge_svg(span):
    if span is None:
        return '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"/>'
    key, action = html.escape(span["key"]), html.escape(span["action"])
    key_size = 56 if len(span["key"]) <= 3 else 28
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}">
<rect x="1664" y="820" width="232" height="146" rx="14" fill="#232634" stroke="#e5c890" stroke-width="2"/>
<text x="1780" y="847" text-anchor="middle" fill="#81c8be" font-family="sans-serif" font-size="15" font-weight="bold" letter-spacing="2">KEY PRESSED</text>
<text x="1780" y="905" text-anchor="middle" fill="#e5c890" font-family="JetBrains Mono,Menlo,monospace" font-size="{key_size}" font-weight="bold">{key}</text>
<text x="1780" y="946" text-anchor="middle" fill="#c6d0f5" font-family="sans-serif" font-size="18">{action}</text>
</svg>'''


def timeline_segments(spans, duration):
    result = []
    cursor = 0
    for span in spans:
        if span["start"] > cursor:
            result.append((span["start"] - cursor, None))
        if span["end"] > span["start"]:
            result.append((span["end"] - span["start"], span))
        cursor = span["end"]
    if cursor < duration:
        result.append((duration - cursor, None))
    return result


def run(argv, cwd=None, timeout=120):
    subprocess.run(argv, cwd=cwd, stdin=subprocess.DEVNULL, check=True, timeout=timeout)


def export(args):
    require(args.input.is_file() and args.metadata.is_file(), "Input recording and key-event metadata are required")
    require(not args.output.exists(), "Output already exists; choose another path")
    require(args.output.suffix == ".mp4", "Output must be MP4")
    require(0.25 <= args.speed <= 4 and 0 < args.source_duration <= 90, "Invalid speed/duration")
    require(shutil.which("ffmpeg") and shutil.which("rsvg-convert"), "ffmpeg and rsvg-convert are required")
    data = json.loads(args.metadata.read_text())
    require(data.get("key_events"), "No automation key log; do not invent pressed keys")
    duration = args.source_duration / args.speed
    spans = key_spans(data["key_events"], args.speed, duration)
    segments = timeline_segments(spans, duration)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ytui-keycast-export-") as temporary:
        directory = Path(temporary)
        cache = {}
        concat = []
        for hold, span in segments:
            label = (span["key"], span["action"]) if span else None
            if label not in cache:
                name = f"keys-{len(cache):03}"
                source = directory / f"{name}.svg"
                destination = directory / f"{name}.png"
                source.write_text(badge_svg(span))
                run(["rsvg-convert", "--output", str(destination), str(source)], timeout=10)
                cache[label] = destination.name
            concat.extend([f"file '{cache[label]}'", f"duration {hold:.9f}"])
        concat.append(concat[-2])
        (directory / "keys.ffconcat").write_text("ffconcat version 1.0\n" + "\n".join(concat) + "\n")
        filters = (
            f"[0:v]trim=duration={args.source_duration},setpts=(PTS-STARTPTS)/{args.speed},"
            f"crop={args.crop},scale=1920:-2:flags=lanczos,"
            "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x232634,setsar=1,fps=30[app];"
            "[1:v]fps=30,format=rgba[keys];"
            "[app][keys]overlay=0:0:format=auto,format=yuv420p[out]"
        )
        run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
             "-i", str(args.input.resolve()), "-f", "concat", "-safe", "0", "-i", "keys.ffconcat",
             "-filter_complex", filters, "-map", "[out]", "-t", f"{duration:.6f}",
             "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-movflags", "+faststart",
             str(args.output.resolve())], cwd=directory)
    chapters = [{"start": round(chapter["start"] / args.speed, 3), "title": chapter["title"]}
                for chapter in data.get("chapters", [])]
    args.output.with_suffix(".json").write_text(json.dumps({
        "speed": args.speed, "duration": duration, "source_duration": args.source_duration,
        "keycaster": "Automation-owned key events only; export overlay, not a global or live input hook",
        "key_spans": spans, "chapters": chapters,
    }, indent=2))
    print(f"Exported {duration:g}s at {args.speed:g}x with {len(spans)} actual key events: {args.output}")


def self_test():
    events = [{"at": 2, "key": "j", "action": "Move down"},
              {"at": 3, "key": "Ctrl + F", "action": "Find on YouTube"},
              {"at": 8, "key": "Ali & <", "action": "Type filter"}]
    spans = key_spans(events, 2, 5)
    require(spans[0]["start"] == 1 and spans[0]["end"] == 1.5, "Speed/next-event timing wrong")
    require(spans[1]["end"] == 2.6 and spans[-1]["end"] == 5, "Hold duration wrong")
    require(abs(sum(hold for hold, _ in timeline_segments(spans, 5)) - 5) < 1e-8, "Timeline duration wrong")
    require("&amp; &lt;" in badge_svg(spans[-1]), "Key labels must be XML escaped")
    try:
        key_spans(list(reversed(events)), 2, 5)
    except ValueError:
        pass
    else:
        raise ValueError("Non-monotonic input was accepted")
    print("Keycaster export self-test: timestamp scaling, expiration, complete timeline, XML escaping, invalid input passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, nargs="?")
    parser.add_argument("metadata", type=Path, nargs="?")
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--speed", type=float, default=2)
    parser.add_argument("--source-duration", type=float, default=56)
    parser.add_argument("--crop", default="2482:1350:16:96", help="Validated native-master crop; inspect any new window geometry")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
    else:
        if args.input is None or args.metadata is None or args.output is None:
            parser.error("input, metadata, and output are required")
        export(args)


if __name__ == "__main__":
    main()
