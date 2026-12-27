import { expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { useTerminalDimensions } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import { compactStatus, KeyHints, SmallTerminal } from "../src/Chrome.js";
import { colors } from "../src/theme.js";

async function render(node: ReactNode, width: number, height: number) {
  const ui = await testRender(node, { width, height });
  await act(async () => {
    await ui.flush();
  });
  return ui;
}

const hints = [
  ["Enter", "play"],
  ["s", "save"],
  ["r", "refresh"],
  ["?", "help"],
  ["q", "quit"],
  ["Shift-R", "refresh all"],
  ["/", "filter"],
] as const;
const rgb = (hex: string) =>
  [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));

for (const [width, count] of [
  [50, 4],
  [80, 6],
] as const)
  test(`KeyHints renders only complete priority-ordered controls at ${width} columns`, async () => {
    const ui = await render(<KeyHints items={hints} width={width} />, width + 10, 2);
    try {
      const lines = ui
        .captureCharFrame()
        .split("\n")
        .map((line) => line.trimEnd());
      const expected = hints
        .slice(0, count)
        .map(([key, label]) => ` ${key}  ${label}`)
        .join("  ");
      expect(lines[0]).toBe(expected);
      expect(lines.slice(1).every((line) => line === "")).toBe(true);
      expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(width);
      for (const [, label] of hints.slice(count)) expect(lines[0]).not.toContain(label);
    } finally {
      act(() => ui.renderer.destroy());
    }
  });

test("KeyHints uses accent keycaps on panelActive with muted labels outside the cap", async () => {
  const ui = await render(<KeyHints items={[["q", "quit"]]} width={20} />, 20, 2);
  try {
    const spans = ui.captureSpans().lines[0]!.spans;
    const key = spans.find((span) => span.text.includes("q"))!;
    const label = spans.find((span) => span.text.includes("quit"))!;
    expect(key.text).toBe(" q ");
    expect(key.bg.toInts().slice(0, 3)).toEqual(rgb(colors.panelActive));
    expect(key.fg.toInts().slice(0, 3)).toEqual(rgb(colors.accent));
    expect(label.fg.toInts().slice(0, 3)).toEqual(rgb(colors.muted));
    expect(label.bg.toInts().slice(0, 3)).not.toEqual(rgb(colors.panelActive));
  } finally {
    act(() => ui.renderer.destroy());
  }
});

for (const width of [0, 8, 9, 18, 19])
  test(`KeyHints fits wide and combining characters by terminal cells at width ${width}`, async () => {
    const items = [
      ["界", "見る"],
      ["e\u0301", "edit"],
    ] as const;
    const ui = await render(<KeyHints items={items} width={width} />, 25, 2);
    try {
      const line = ui.captureCharFrame().split("\n")[0]!.trimEnd();
      const count = width < 9 ? 0 : width < 19 ? 1 : 2;
      expect(line).toBe(
        items
          .slice(0, count)
          .map(([key, label]) => ` ${key}  ${label}`)
          .join("  "),
      );
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
    } finally {
      act(() => ui.renderer.destroy());
    }
  });

test("KeyHints never substitutes a lower-priority hint for a control that cannot fit", async () => {
  const ui = await render(
    <KeyHints
      items={[
        ["Shift-Enter", "open selected video"],
        ["q", "quit"],
      ]}
      width={12}
    />,
    20,
    2,
  );
  try {
    expect(ui.captureCharFrame().trim()).toBe("");
  } finally {
    act(() => ui.renderer.destroy());
  }
});

function ResizingTerminal() {
  const { width, height } = useTerminalDimensions();
  return <SmallTerminal width={width} height={height} />;
}

test("SmallTerminal stays centered and readable while resizing from 49×15 through 20×6 to tiny", async () => {
  const ui = await render(<ResizingTerminal />, 49, 15);
  try {
    let frame = ui.captureCharFrame();
    for (const text of [
      "ytui",
      "A little more room",
      "Resize to at least 50 × 16",
      "Current: 49 × 15",
      "q",
      "quit",
    ])
      expect(frame).toContain(text);
    const title = frame.split("\n").find((line) => line.includes("ytui"))!;
    expect(Math.abs(title.indexOf("ytui") - (49 - 4) / 2)).toBeLessThanOrEqual(1);
    expect(
      ui
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .some(
          (span) =>
            span.text.includes("q") &&
            span.bg.toInts().slice(0, 3).join() === rgb(colors.panelActive).join(),
        ),
    ).toBe(true);
    await act(async () => {
      ui.resize(20, 6);
      await Bun.sleep(80);
    });
    await ui.flush();
    frame = ui.captureCharFrame();
    for (const text of ["ytui", "A little more room", "Need 50 × 16", "Current: 20 × 6", "quit"])
      expect(frame).toContain(text);
    expect(frame.split("\n").every((line) => Bun.stringWidth(line) <= 20)).toBe(true);
    await act(async () => {
      ui.resize(1, 1);
      await Bun.sleep(80);
    });
    await ui.flush();
    expect(ui.captureCharFrame().trim()).toBe("q");
  } finally {
    act(() => ui.renderer.destroy());
  }
});

for (const [width, height] of [
  [2, 2],
  [5, 3],
  [25, 4],
  [0, 0],
  [-1, -2],
] as const)
  test(`SmallTerminal safely fits ${width}×${height}`, async () => {
    const ui = await render(
      <SmallTerminal width={width} height={height} />,
      Math.max(1, width),
      Math.max(1, height),
    );
    try {
      const frame = ui.captureCharFrame();
      const lines = frame.split("\n");
      expect(lines.every((line) => Bun.stringWidth(line) <= Math.max(1, width))).toBe(true);
      if (width > 0 && height > 0) expect(frame).toContain("q");
      else expect(frame.trim()).toBe("");
    } finally {
      act(() => ui.renderer.destroy());
    }
  });

test("compactStatus replaces saved-file paths with actionable or generic success labels", () => {
  const note = "Note saved: /synthetic/very long folder/notes/fixture.org · e opens in Neovim";
  expect(compactStatus(note, 80)).toBe("Note saved · e opens in Neovim");
  expect(compactStatus("Note saved: /synthetic/notes/fixture.org", 80)).toBe(
    "Note saved · e opens in Neovim",
  );
  expect(compactStatus("Comments saved: /synthetic/comments/fixture.json", 80)).toBe(
    "Comments saved",
  );
  expect(compactStatus("Transcript saved: ./synthetic/fixture.txt", 80)).toBe("Transcript saved");
  expect(compactStatus("Export saved: C:\\synthetic\\fixture.json", 80)).toBe("Export saved");
  expect(compactStatus("Note saved: ~/synthetic/fixture.org", 80)).toBe(
    "Note saved · e opens in Neovim",
  );
  expect(
    compactStatus(
      "Note saved: /synthetic/Why error handling failed; a review.org · e opens in Neovim",
      80,
    ),
  ).toBe("Note saved · e opens in Neovim");
  expect(note).toBe(
    "Note saved: /synthetic/very long folder/notes/fixture.org · e opens in Neovim",
  );
});

test("compactStatus preserves error and ordinary status details except one-line truncation", () => {
  for (const status of [
    "Note failed: EACCES /synthetic/notes/fixture.org",
    "Could not save: /synthetic/notes/fixture.org",
    "Note saved: /synthetic/fixture.org; editor failed: fixture diagnostic",
    "Transcript saved at /synthetic/fixture.txt; summarizer failed: fixture diagnostic",
    "Note saved: /synthetic/fixture.org · error opening editor",
    "Library change saved. Delete only removes the local playlist, not its videos.",
    "Player starting: fixture title",
  ]) {
    expect(compactStatus(status, 200)).toBe(status);
    expect(compactStatus(status, 20)).toBe(`${status.slice(0, 19)}…`);
  }
  expect(compactStatus("Failed:\nfixture\tdiagnostic", 80)).toBe("Failed: fixture diagnostic");
});

test("compactStatus shortens only process path prefixes while preserving meaningful stderr", () => {
  const path = "/synthetic/very/long/tool/directory/".repeat(8) + "yt-dlp";
  const status = `${path} exited with 1: fixture unavailable: HTTP 403`;
  expect(compactStatus(status, 80)).toBe("Command failed (1): fixture unavailable: HTTP 403");
  expect(compactStatus(status, 35)).toBe("Command failed (1): fixture unavai…");
  expect(compactStatus(`${path} exited with 127: fixture tool missing\nfixture detail`, 100)).toBe(
    "Command failed (127): fixture tool missing fixture detail",
  );
  expect(compactStatus(`Error: ${path} exited with 2: fixture stderr`, 80)).toBe(
    "Command failed (2): fixture stderr",
  );
  expect(compactStatus("C:\\synthetic\\tools\\fixture.exe exited with 3: fixture stderr", 80)).toBe(
    "Command failed (3): fixture stderr",
  );
  expect(compactStatus("mpv exited with 1: fixture stderr", 80)).toBe(
    "mpv exited with 1: fixture stderr",
  );
  expect(compactStatus(`Command timed out: ${path}`, 1000)).toBe(`Command timed out: ${path}`);
  expect(status).toBe(`${path} exited with 1: fixture unavailable: HTTP 403`);
});

test("compactStatus bounds Unicode text without splitting wide or combining graphemes", () => {
  expect(compactStatus("界界界", 4)).toBe("界…");
  expect(compactStatus("e\u0301e\u0301e\u0301", 2)).toBe("e\u0301…");
  expect(compactStatus("👩‍💻👩‍💻", 3)).toBe("👩‍💻…");
  expect(compactStatus("fixture", 1)).toBe("…");
  for (const width of [0, -1, Number.NaN]) expect(compactStatus("fixture", width)).toBe("");
  for (const width of [1, 2, 4, 10, 50])
    expect(Bun.stringWidth(compactStatus("界e\u0301👩‍💻".repeat(10), width))).toBeLessThanOrEqual(
      width,
    );
  expect(compactStatus("Note saved: /synthetic/fixture.org", 15)).toBe("Note saved · e…");
});
