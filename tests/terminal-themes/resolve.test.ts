import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyTerminalAppearancePatch,
  DEFAULT_TERMINAL_APPEARANCE,
  TerminalAppearancePatchSchema,
  TerminalAppearanceSchema,
} from "@matrix-os/contracts/terminal-appearance";
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import {
  BUILTIN_TERMINAL_THEMES,
  contrastRatio,
  contrastVerdict,
  herdrDisplayColors,
  legacyShellThemeToThemeId,
  resolveTerminalTheme,
  terminalFontStack,
  xtermOptions,
} from "@matrix-os/terminal-themes";

const custom: TerminalTheme = { ...BUILTIN_TERMINAL_THEMES[0]!, id: "my-look", name: "My look", source: "user" };

describe("terminal theme model", () => {
  it("ships the six Figma looks plus the legacy palettes, all valid and unique", () => {
    const ids = BUILTIN_TERMINAL_THEMES.map((theme) => theme.id);
    expect(ids.slice(0, 6)).toEqual(["matrix-light", "matrix-night", "paper", "midnight", "forest", "high-contrast"]);
    expect(ids).toContain("matrix-classic");
    expect(new Set(ids).size).toBe(ids.length);
    for (const theme of BUILTIN_TERMINAL_THEMES) expect(TerminalThemeSchema.safeParse(theme).success).toBe(true);
  });

  it("follow mode resolves light/dark look from app mode; pinned ignores it", () => {
    const follow = { ...DEFAULT_TERMINAL_APPEARANCE, lightThemeId: "paper", darkThemeId: "forest" };
    expect(resolveTerminalTheme({ appearance: follow, mode: "light" }).id).toBe("paper");
    expect(resolveTerminalTheme({ appearance: follow, mode: "dark" }).id).toBe("forest");
    const pinned = { ...follow, themeSource: "pinned" as const, pinnedThemeId: "midnight" };
    expect(resolveTerminalTheme({ appearance: pinned, mode: "light" }).id).toBe("midnight");
    expect(resolveTerminalTheme({ appearance: pinned, mode: "dark" }).id).toBe("midnight");
  });

  it("a pane override wins; an unknown override or missing theme falls back to the default", () => {
    expect(resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode: "dark", overrideId: "paper" }).id).toBe("paper");
    expect(resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode: "dark", overrideId: "gone" }).id).toBe("matrix-night");
    const missing = { ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: "deleted-theme" };
    expect(resolveTerminalTheme({ appearance: missing, mode: "dark" }).id).toBe("matrix-night");
    expect(resolveTerminalTheme({ appearance: { ...missing, darkThemeId: "my-look" }, mode: "dark", themes: [custom] }).id).toBe("my-look");
  });

  it("a user theme can never replace a built-in id", () => {
    const impostor = { ...custom, id: "matrix-night", background: "#FF0000" };
    expect(resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode: "dark", themes: [impostor] }).background).not.toBe("#FF0000");
  });

  it("contrast ratio matches WCAG for known pairs", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrastVerdict("#000000", "#FFFFFF").label).toBe("21.0 : 1 · passes");
    expect(contrastVerdict("#777777", "#FFFFFF")).toMatchObject({ passes: false, warn: false });
    expect(contrastVerdict("#BBBBBB", "#FFFFFF")).toMatchObject({ passes: false, warn: true });
  });

  it("every built-in look's text passes 4.5:1 against its background", () => {
    for (const theme of BUILTIN_TERMINAL_THEMES.slice(0, 6)) {
      expect(contrastRatio(theme.foreground, theme.background), theme.id).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("maps legacy shell theme ids to built-ins", () => {
    expect(legacyShellThemeToThemeId("dark")).toBe("matrix-night");
    expect(legacyShellThemeToThemeId("light")).toBe("matrix-light");
    expect(legacyShellThemeToThemeId("matrix")).toBe("matrix-classic");
    expect(legacyShellThemeToThemeId("powerlevel10k-classic")).toBe("powerlevel10k-classic");
    expect(legacyShellThemeToThemeId("nope")).toBeUndefined();
  });
});

describe("appearance document", () => {
  it("defaults match 19.2 (Geist Mono 13px, 1.35, ligatures, Bar, blink, 10px, visual flash, 10,000, Option as Meta)", () => {
    expect(DEFAULT_TERMINAL_APPEARANCE).toMatchObject({
      font: { family: "Geist Mono", size: 13, lineHeight: 1.35, ligatures: true },
      cursor: { style: "bar", blink: true }, padding: 10, bell: "visual", scrollbackLines: 10_000, optionAsMeta: true,
    });
  });

  it("ranges enforced (size 9-32, line height 1.0-2.0, padding 0-32, scrollback 1k-50k), font family rejects ;{}<>", () => {
    for (const bad of [{ font: { size: 8 } }, { font: { size: 33 } }, { font: { lineHeight: 2.1 } }, { padding: 33 }, { scrollbackLines: 999 }, { scrollbackLines: 50_001 }, { font: { family: "x;}" } }, { font: { family: "<b>" } }]) {
      expect(TerminalAppearancePatchSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("patches merge nested fields and always yield a valid document", () => {
    const patch = fc.record({
      font: fc.option(fc.record({ size: fc.integer({ min: 9, max: 32 }) }), { nil: undefined }),
      cursor: fc.option(fc.record({ blink: fc.boolean() }), { nil: undefined }),
      padding: fc.option(fc.integer({ min: 0, max: 32 }), { nil: undefined }),
      themeSource: fc.option(fc.constantFrom("follow" as const, "pinned" as const), { nil: undefined }),
    });
    fc.assert(fc.property(patch, (p) => {
      const next = applyTerminalAppearancePatch(DEFAULT_TERMINAL_APPEARANCE, p);
      expect(TerminalAppearanceSchema.safeParse(next).success).toBe(true);
      expect(next.font.family).toBe("Geist Mono");
      if (p.font?.size) expect(next.font.size).toBe(p.font.size);
    }));
  });

  it("maps to xterm options and herdr display facts", () => {
    const theme = resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode: "dark" });
    const options = xtermOptions(DEFAULT_TERMINAL_APPEARANCE, theme);
    expect(options).toMatchObject({ fontSize: 13, lineHeight: 1.35, cursorStyle: "bar", scrollback: 10_000, macOptionIsMeta: true });
    expect(options.theme.background).toBe(theme.background);
    expect(terminalFontStack("JetBrains Mono")).toMatch(/^"JetBrains Mono", "Geist Mono"/);
    expect(herdrDisplayColors(theme)).toEqual({ fg: "#d8e0d6", bg: "#0f1411", cursor: "#6fd08c" });
  });

  // Hamed 2026-12-13: prompt glyphs (Apple, house) showed blank in Matrix but not in Herdr. Nerd Font symbols sit in
  // the Private Use Area, so the stack names Nerd Fonts after the chosen font and before the system fallbacks.
  it("falls back to Nerd Font symbols before system monospace fonts", () => {
    const stack = terminalFontStack("Geist Mono");
    expect(stack.indexOf('"Symbols Nerd Font Mono"')).toBeGreaterThan(stack.indexOf('"Geist Mono"'));
    expect(stack.indexOf('"MesloLGS NF"')).toBeGreaterThan(-1);
    expect(stack.indexOf('"Symbols Nerd Font Mono"')).toBeLessThan(stack.indexOf("ui-monospace"));
  });
});
