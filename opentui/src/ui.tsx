import { type MouseEvent, TextAttributes } from "@opentui/core";
import type { ReactNode } from "react";
import { colors } from "./theme.js";

export const fit = (value: string, width: number) => {
  if (width <= 0) return "";
  const characters = Array.from(value);
  return characters.length > width
    ? `${characters.slice(0, Math.max(0, width - 1)).join("")}…`
    : value + " ".repeat(width - characters.length);
};

export const Line = ({
  children,
  width,
  bg,
  fg = colors.text,
  bold = false,
}: {
  children: ReactNode;
  width?: number;
  bg?: string | undefined;
  fg?: string | undefined;
  bold?: boolean | undefined;
}) => (
  <box
    height={1}
    flexShrink={0}
    {...(bg === undefined ? {} : { backgroundColor: bg })}
    {...(width === undefined ? {} : { width })}
  >
    <text
      wrapMode="none"
      truncate
      fg={fg}
      {...(bg === undefined ? {} : { bg })}
      {...(bold ? { attributes: TextAttributes.BOLD } : {})}
    >
      {children}
    </text>
  </box>
);

export const Pane = ({
  title,
  children,
  width,
  height,
  active = false,
  onMouseScroll,
}: {
  onMouseScroll?: (event: MouseEvent) => void;
  title: string;
  children: ReactNode;
  width: number;
  height: number;
  active?: boolean;
}) => (
  <box
    {...(onMouseScroll ? { onMouseScroll } : {})}
    width={width}
    height={height}
    flexDirection="column"
    border
    borderStyle="rounded"
    borderColor={active ? colors.accent : colors.border}
    backgroundColor={colors.background}
    title={` ${title} `}
  >
    {children}
  </box>
);

export const Divider = ({ width }: { width: number }) => (
  <Line width={width} fg={colors.border}>
    {"─".repeat(Math.max(0, width))}
  </Line>
);

export const EmptyState = ({ lines }: { lines: string[] }) => (
  <box flexGrow={1} flexDirection="column" justifyContent="center" alignItems="center">
    {lines.map((line) => (
      <Line key={line} fg={colors.muted}>
        {line}
      </Line>
    ))}
  </box>
);
