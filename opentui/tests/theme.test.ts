import { expect, test } from "bun:test";
import { colors, configureTheme, infoColors } from "../src/theme.js";

test("Frappé retains its palette with red accent and distinct selection, respecting explicit overrides", () => {
  try {
    configureTheme("catppuccin-frappe", {});
    expect(colors.background).toBe("#303446");
    expect(colors.accent).toBe("#e78284");
    expect(infoColors.link).toBe(colors.accent);
    expect(colors.text).toBe("#c6d0f5");
    expect(colors.panelActive).toBe("#51576d");
    configureTheme("catppuccin-frappe", { accent: "#81c8be", panel: "#123456" });
    expect(colors.accent).toBe("#81c8be");
    expect(infoColors.link).toBe(colors.accent);
    expect(colors.panelActive).toBe("#123456");
  } finally {
    configureTheme("catppuccin-frappe", {});
  }
});
