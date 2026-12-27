"""Small text-only VT frame decoder for cursor-positioned OpenTUI PTY assertions."""

import re

CSI = re.compile(r"\x1b\[([0-9;?=>]*)([ -/]*)([@-~])")


def frame(data, width=110, height=32):
    text = data.decode("utf-8", "replace")
    rows = [[" "] * width for _ in range(height)]
    x = y = saved_x = saved_y = 0
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\x1b":
            if index + 1 >= len(text):
                break
            prefix = text[index + 1]
            if prefix in "]P_^":
                end = text.find("\x1b\\", index + 2)
                bell = text.find("\x07", index + 2) if prefix == "]" else -1
                if bell >= 0 and (end < 0 or bell < end):
                    index = bell + 1
                elif end >= 0:
                    index = end + 2
                else:
                    break
                continue
            match = CSI.match(text, index)
            if match:
                parameters, _, command = match.groups()
                values = [int(value) if value.isdigit() else 0 for value in parameters.split(";")]
                first = values[0] or 1
                if command in "Hf":
                    y = min(height - 1, first - 1)
                    x = min(width - 1, ((values[1] if len(values) > 1 else 1) or 1) - 1)
                elif command == "A":
                    y = max(0, y - first)
                elif command == "B":
                    y = min(height - 1, y + first)
                elif command == "C":
                    x = min(width - 1, x + first)
                elif command == "D":
                    x = max(0, x - first)
                elif command == "G":
                    x = min(width - 1, first - 1)
                elif command == "J" and values[0] in (2, 3):
                    rows = [[" "] * width for _ in range(height)]
                elif command == "K":
                    start, stop = (0, width) if values[0] == 2 else (0, x + 1) if values[0] == 1 else (x, width)
                    rows[y][start:stop] = [" "] * (stop - start)
                elif command == "s":
                    saved_x, saved_y = x, y
                elif command == "u" and not parameters:
                    x, y = saved_x, saved_y
                index = match.end()
                continue
            index += 2
            continue
        if char == "\r":
            x = 0
        elif char == "\n":
            y = min(height - 1, y + 1)
        elif char.isprintable():
            if x >= width:
                x = 0
                y = min(height - 1, y + 1)
            rows[y][x] = char
            x += 1
        index += 1
    return "\n".join("".join(row).rstrip() for row in rows)
