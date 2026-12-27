const base = {
  background: "#303446",
  panel: "#414559",
  panelActive: "#51576d",
  text: "#c6d0f5",
  muted: "#a5adce",
  subtle: "#838ba7",
  accent: "#e78284",
  green: "#a6d189",
  yellow: "#e5c890",
  red: "#e78284",
  border: "#626880",
  black: "#292c3c",
} as const;

export const colors: Record<keyof typeof base, string> = { ...base };

export const configureTheme = (name: string, overrides: Record<string, string>) => {
  const presets: Record<string, string[]> = {
    "catppuccin-mocha": [
      "#1e1e2e",
      "#313244",
      "#cdd6f4",
      "#a6adc8",
      "#cba6f7",
      "#a6e3a1",
      "#f9e2af",
      "#45475a",
    ],
    "catppuccin-latte": [
      "#eff1f5",
      "#e6e9ef",
      "#4c4f69",
      "#6c6f85",
      "#8839ef",
      "#40a02b",
      "#df8e1d",
      "#bcc0cc",
    ],
    "tokyo-night": [
      "#1a1b26",
      "#24283b",
      "#c0caf5",
      "#9aa5ce",
      "#7aa2f7",
      "#9ece6a",
      "#e0af68",
      "#414868",
    ],
    gruvbox: [
      "#282828",
      "#3c3836",
      "#ebdbb2",
      "#a89984",
      "#d3869b",
      "#b8bb26",
      "#fabd2f",
      "#665c54",
    ],
  };
  Object.assign(colors, base);
  const keys = [
    "background",
    "panel",
    "text",
    "muted",
    "accent",
    "green",
    "yellow",
    "border",
  ] as const;
  keys.forEach((key, index) => {
    colors[key] = presets[name]?.[index] ?? base[key];
  });
  for (const [key, value] of Object.entries(overrides))
    colors[key === "warning" ? "yellow" : (key as keyof typeof base)] = value;
  colors.panelActive =
    name === "catppuccin-frappe" && !overrides.panel ? base.panelActive : colors.panel;
  Object.assign(
    infoColors,
    name === "catppuccin-frappe"
      ? {
          title: colors.text,
          creator: "#81c8be",
          date: "#babbf1",
          duration: "#ef9f76",
          saved: colors.green,
          watched: "#99d1db",
          link: colors.accent,
          stats: "#b5bfe2",
        }
      : {
          title: colors.text,
          creator: colors.green,
          date: colors.muted,
          duration: colors.yellow,
          saved: colors.green,
          watched: colors.accent,
          link: colors.accent,
          stats: colors.muted,
        },
  );
};

export const infoColors = {
  title: "#c6d0f5",
  creator: "#81c8be",
  date: "#babbf1",
  duration: "#ef9f76",
  saved: "#a6d189",
  watched: "#99d1db",
  link: "#e78284",
  stats: "#b5bfe2",
};
export const panelProps = {
  border: true,
  borderStyle: "rounded" as const,
  borderColor: colors.border,
  backgroundColor: colors.background,
};
