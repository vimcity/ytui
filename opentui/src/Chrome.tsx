import { TextAttributes } from "@opentui/core";
import { colors } from "./theme.js";

const cells = (value: string) => Bun.stringWidth(value);
const size = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, " ");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const ellipsize = (value: string, width: number): string => {
  const limit = size(width);
  if (limit === 0) return "";
  if (cells(value) <= limit) return value;
  let result = "";
  for (const { segment } of graphemes.segment(value)) {
    if (cells(result + segment) > limit - 1) break;
    result += segment;
  }
  return `${result}…`;
};

export function KeyHints({
  items,
  width,
}: {
  items: readonly (readonly [string, string])[];
  width: number;
}) {
  const limit = size(width);
  const visible: { key: string; label: string; width: number }[] = [];
  let used = 0;
  for (const [rawKey, rawLabel] of items) {
    const key = oneLine(rawKey);
    const label = oneLine(rawLabel);
    const hintWidth = cells(key) + cells(label) + 3;
    const gap = visible.length ? 2 : 0;
    // Keep a priority-ordered prefix; never clip a key or its action label.
    if (used + gap + hintWidth > limit) break;
    visible.push({ key, label, width: hintWidth });
    used += gap + hintWidth;
  }
  return (
    <box width={limit} height={1} flexShrink={0} flexDirection="row" gap={2} overflow="hidden">
      {visible.map((hint, index) => (
        <box key={index} width={hint.width} height={1} flexShrink={0}>
          <text wrapMode="none" fg={colors.muted}>
            <span
              bg={colors.panelActive}
              fg={colors.accent}
              attributes={TextAttributes.BOLD}
            >{` ${hint.key} `}</span>
            {` ${hint.label}`}
          </text>
        </box>
      ))}
    </box>
  );
}

export function SmallTerminal({ width, height }: { width: number; height: number }) {
  const columns = size(width);
  const rows = size(height);
  const bordered = columns >= 26 && rows >= 9;
  const cardWidth = Math.min(42, columns);
  const innerWidth = Math.max(0, cardWidth - (bordered ? 4 : 0));
  const resize =
    cells("Resize to at least 50 × 16") <= innerWidth
      ? "Resize to at least 50 × 16"
      : "Need 50 × 16";
  const lines =
    rows >= 5
      ? ["ytui", "A little more room", resize, `Current: ${columns} × ${rows}`]
      : rows === 4
        ? ["ytui", resize, `${columns} × ${rows}`]
        : rows === 3
          ? ["ytui", resize]
          : rows === 2
            ? ["ytui"]
            : [];
  const cardHeight = Math.min(rows, lines.length + 1 + (bordered ? 4 : 0));
  return (
    <box
      width={columns}
      height={rows}
      flexShrink={0}
      backgroundColor={colors.background}
      alignItems="center"
      justifyContent="center"
      overflow="hidden"
    >
      <box
        width={cardWidth}
        height={cardHeight}
        flexShrink={0}
        flexDirection="column"
        alignItems="center"
        backgroundColor={colors.panel}
        {...(bordered ? { borderStyle: "rounded" as const, borderColor: colors.border } : {})}
        border={bordered}
        padding={bordered ? 1 : 0}
        overflow="hidden"
      >
        {lines.map((line, index) => (
          <text
            key={index}
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={index === 0 ? colors.red : index === 1 && rows >= 5 ? colors.text : colors.muted}
            attributes={index === 0 ? TextAttributes.BOLD : TextAttributes.NONE}
          >
            {ellipsize(line, innerWidth)}
          </text>
        ))}
        {rows > 0 &&
          (innerWidth >= 8 ? (
            <KeyHints items={[["q", "quit"]]} width={8} />
          ) : (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={colors.accent}
              bg={colors.panelActive}
            >
              {innerWidth >= 3 ? " q " : innerWidth > 0 ? "q" : ""}
            </text>
          ))}
      </box>
    </box>
  );
}

export function compactStatus(status: string, width: number): string {
  let display = status;
  if (/^Note saved: (?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/])[^\r\n]+ · e opens in Neovim$/.test(status))
    return ellipsize("Note saved · e opens in Neovim", width);
  const commandFailure =
    /^(?:Error: )?(?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/])[^\r\n]*? exited with (\d+): ([\s\S]*)$/.exec(
      status,
    );
  if (commandFailure) display = `Command failed (${commandFailure[1]}): ${commandFailure[2]}`;
  const saved = /^([A-Za-z][A-Za-z -]* saved):\s*((?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/]).+)$/.exec(
    status,
  );
  if (saved) {
    const path = saved[2]!.replace(/ · e opens in Neovim$/, "");
    // Only compact success notices, not diagnostics appended to a saved path.
    if (!/[;\r\n]|\s[·|]\s|\b(?:failed|error|warning)\b/i.test(path)) {
      display = saved[1] === "Note saved" ? "Note saved · e opens in Neovim" : saved[1]!;
    }
  }
  return ellipsize(oneLine(display), width);
}
