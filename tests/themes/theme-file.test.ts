import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_THEMES, MAX_THEME_FILE_BYTES, ThemeFileSchema, deriveThemeFilePalette, themeContrastRatio, validateThemeContrast,
} from "@matrix-os/contracts/theme-file";
import { deriveThemeVariant, getThemeVariant, unifiedThemes, STUDIO_THEME_IDS } from "@matrix-os/brand/themes";
import { normalizeAppearance } from "@matrix-os/brand/themes/preferences";

const valid = { schemaVersion: 1, id: "sunset-file", name: "Sunset", base: "light", canvas: "#fbf0e8", accent: "#b4441f" };

describe("ThemeFileSchema", () => {
  // Fault: a theme file smuggles CSS (url(), expressions) or oversized data into the renderer.
  it("accepts hex only and refuses url(), names and unknown fields", () => {
    expect(ThemeFileSchema.safeParse(valid).success).toBe(true);
    for (const bad of [
      { ...valid, accent: "url(https://x)" }, { ...valid, canvas: "red" }, { ...valid, tokens: { background: "#fff" } },
      { ...valid, tokens: { background: "var(--x)" } }, { ...valid, script: "x" }, { ...valid, schemaVersion: 2 },
      { ...valid, background: { image: "../../etc/passwd", fit: "cover" } },
    ]) expect(ThemeFileSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(MAX_THEME_FILE_BYTES).toBe(65_536);
  });
});

describe("contrast", () => {
  it("rejects a palette with zero checked pairs (no vacuous pass)", () => {
    expect(validateThemeContrast({ chrome: {} })).toEqual({ ok: false, checked: 0, pair: "none", ratio: 0 });
  });

  it("rejects just under 4.5:1 and accepts at 4.5:1", () => {
    // #767676 on white is 4.54:1; #777777 is 4.48:1.
    expect(themeContrastRatio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(validateThemeContrast({ chrome: { foreground: "#767676", background: "#ffffff" } })).toMatchObject({ ok: true, checked: 1 });
    expect(validateThemeContrast({ chrome: { foreground: "#777777", background: "#ffffff" } })).toEqual({ ok: false, checked: 1, pair: "chrome.foreground/background", ratio: 4.47 });
  });

  it("names the failing pair of a low-contrast file", () => {
    const palette = deriveThemeFilePalette({ base: "light", canvas: "#3a3a3a" });
    expect(validateThemeContrast(palette)).toMatchObject({ ok: false, pair: "chrome.foreground/background" });
  });
});

describe("parity with @matrix-os/brand", () => {
  // Fault: the gateway's contrast verdict and preview disagree with what the renderer paints.
  it("derives the same checked colours as brand for any canvas and accent", () => {
    const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
    fc.assert(fc.property(fc.constantFrom("light" as const, "dark" as const), fc.option(hex, { nil: undefined }), fc.option(hex, { nil: undefined }), (base, canvas, accent) => {
      const mine = deriveThemeFilePalette({ base, ...(canvas ? { canvas } : {}), ...(accent ? { accent } : {}) });
      const brand = deriveThemeVariant(getThemeVariant("matrix", base), { ...(canvas ? { canvas } : {}), ...(accent ? { accent } : {}) });
      for (const [key, value] of Object.entries(mine.chrome)) expect(value, key).toBe((brand.chrome as Record<string, string>)[key]);
      expect(mine.terminal).toEqual({ foreground: brand.terminal.foreground, background: brand.terminal.background });
    }), { numRuns: 200 });
  });

  it("lists every brand theme once, Studio built-ins first", () => {
    expect(BUILTIN_THEMES.map((theme) => theme.id).sort()).toEqual(unifiedThemes.map((theme) => theme.id).sort());
    expect(BUILTIN_THEMES.filter((theme) => !theme.more).map((theme) => theme.id)).toEqual([...STUDIO_THEME_IDS]);
    for (const theme of BUILTIN_THEMES) {
      const chrome = getThemeVariant(theme.id, theme.base).chrome;
      expect(theme.preview, theme.id).toEqual({ background: chrome.background, foreground: chrome.foreground, card: chrome.card, accent: chrome.primary });
    }
  });

  // Fault (red before this change): normalizeAppearance reset a file theme to Matrix (spec 2773 T6).
  it("keeps file: and app: ids and the accent through normalizeAppearance, and every older id stays valid", () => {
    expect(normalizeAppearance({ themeId: "file:sunset", accent: "#B4441F" })).toMatchObject({ themeId: "file:sunset", accent: "#b4441f" });
    expect(normalizeAppearance({ themeId: "app:notes.paperish" }).themeId).toBe("app:notes.paperish");
    expect(normalizeAppearance({ themeId: "file:../x" }).themeId).toBe("matrix");
    for (const id of ["matrix", "operator", "matrix-neon", "true-black", "one-dark", "dracula", "nord", "gruvbox", "rose-pine", "kanagawa", "vscode"]) {
      expect(normalizeAppearance({ themeId: id }).themeId).toBe(id);
    }
  });

  it("gives the new built-ins readable text in both modes", () => {
    for (const id of STUDIO_THEME_IDS) for (const mode of ["light", "dark"] as const) {
      const variant = getThemeVariant(id, mode);
      expect(validateThemeContrast({ chrome: variant.chrome as unknown as Record<string, string>, terminal: variant.terminal as unknown as Record<string, string> }), `${id} ${mode}`).toMatchObject({ ok: true });
    }
  });
});
