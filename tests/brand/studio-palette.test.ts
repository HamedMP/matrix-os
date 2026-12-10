// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { getThemeVariant } from "../../packages/brand/src/themes/index.js";
import { deriveThemeVariant } from "../../packages/brand/src/themes/derive.js";
import { contrastRatio } from "../../packages/brand/src/themes/customization.js";
import { STUDIO_TOKEN_KEYS } from "../../packages/brand/src/studio/tokens.js";
import { paintStudioFonts, paintStudioPalette, studioFontVars, studioPaletteVars } from "../../packages/brand/src/themes/studio-palette.js";

// Hamed: the theme chosen in Settings → Appearance applies to Studio as well as Desktop and Canvas.
// Studio chrome reads only --studio-* (fixed Figma values), so without these overrides a palette or
// accent only flips Studio between Light and Dark.
const modes = ["light", "dark"] as const;
const lum = (hex: string) => (parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16)) / 3;

describe("studioPaletteVars", () => {
  it.each(modes)("keeps Studio Figma-exact for the default Matrix theme (%s)", (mode) => {
    expect(studioPaletteVars(getThemeVariant("matrix", mode).chrome, mode)).toEqual({});
  });

  it.each(modes)("moves only the primary action to a custom accent on Matrix (%s)", (mode) => {
    const chrome = deriveThemeVariant(getThemeVariant("matrix", mode), { accent: "#7c3aed" }).chrome;
    expect(studioPaletteVars(chrome, mode)).toEqual({
      "--studio-action-primary": "#7c3aed",
      "--studio-action-primary-fg": chrome.primaryForeground,
    });
  });

  it.each(["paper", "midnight", "forest", "sunset"].flatMap((id) => modes.map((mode) => [id, mode] as const)))(
    "paints %s (%s) onto the Studio surfaces, text and accent",
    (id, mode) => {
      const chrome = getThemeVariant(id, mode).chrome;
      const vars = studioPaletteVars(chrome, mode);
      expect(vars["--studio-surface-base"]).toBe(chrome.background);
      expect(vars["--studio-text-primary"]).toBe(chrome.foreground);
      expect(vars["--studio-action-primary"]).toBe(chrome.primary);
      expect(vars["--studio-action-primary-fg"]).toBe(chrome.primaryForeground);
      // Figma's hierarchy survives: chrome sits between the surface and the ink, muted text stays readable.
      const base = lum(chrome.background);
      const ink = lum(chrome.foreground);
      const chromeSurface = lum(vars["--studio-surface-chrome"]!);
      expect(Math.sign(chromeSurface - base)).toBe(Math.sign(ink - base));
      expect(Math.abs(chromeSurface - base)).toBeLessThan(Math.abs(ink - base) / 4);
      expect(contrastRatio(vars["--studio-text-muted"]!, chrome.background)).toBeGreaterThanOrEqual(4.5);
      // Translucent Figma borders keep their alpha over the palette ink.
      if (mode === "dark") expect(vars["--studio-border-default"]).toMatch(new RegExp(`^${chrome.foreground}[0-9a-f]{2}$`));
      for (const name of Object.keys(vars)) expect(STUDIO_TOKEN_KEYS).toContain(name.replace(/^--studio-/, ""));
    },
  );
});

describe("studioFontVars", () => {
  it("keeps Studio's Figma fonts for the default Appearance fonts", () => {
    expect(studioFontVars("geist", "jetbrains")).toEqual({});
  });

  it("carries a chosen interface or code font into Studio", () => {
    const vars = studioFontVars("inter", "system");
    expect(vars["--studio-font-sans"]).toMatch(/^Inter,/);
    expect(vars["--studio-font-mono"]).toMatch(/^ui-monospace/);
  });

  it("clears a chosen font when the owner returns to the defaults", () => {
    const root = document.createElement("div");
    paintStudioFonts(root.style, studioFontVars("instrument", "system"));
    paintStudioFonts(root.style, studioFontVars("geist", "jetbrains"));
    expect(root.style.getPropertyValue("--studio-font-sans")).toBe("");
    expect(root.style.getPropertyValue("--studio-font-mono")).toBe("");
  });
});

describe("paintStudioPalette", () => {
  it("clears a previous palette when the owner returns to Matrix", () => {
    const root = document.createElement("div");
    paintStudioPalette(root.style, studioPaletteVars(getThemeVariant("forest", "dark").chrome, "dark"));
    expect(root.style.getPropertyValue("--studio-surface-base")).not.toBe("");
    paintStudioPalette(root.style, studioPaletteVars(getThemeVariant("matrix", "dark").chrome, "dark"));
    const names = Array.from({ length: root.style.length }, (_, index) => root.style.item(index));
    expect(names.filter((name) => name.startsWith("--studio-"))).toEqual([]);
  });
});
