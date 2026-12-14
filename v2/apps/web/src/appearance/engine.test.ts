import { CssColor, ThemeDocument, colorRoles, parseOklch } from "@mos/contracts";
import { colors } from "@mos/ui/tokens";
import { describe, expect, it } from "vite-plus/test";

import { cssDeclarations, resolve } from "./engine";
import { exportTheme, importTheme } from "./json";
import { matrix, presets } from "./presets";

describe("theme documents", () => {
  it("accepts numeric CSS colors and fills in interface defaults", () => {
    const light = { background: "#ABC", chrome: "#cafebe91", foreground: "oklch(20% .08 25deg / 70%)" };
    expect(ThemeDocument.parse({ ...matrix, light, interface: {} })).toMatchObject({
      light,
      interface: { contrast: 1, translucency: 0, density: "comfortable" },
    });
  });

  it.each([
    "#ffff",
    "#ggg",
    "#ff",
    "red",
    "oklch(50% 1)",
    "oklch(1 0 0 / 2)",
    "oklch(20% .2 var(--h))",
    "#aaa; display:none",
    "oklch(1 0 0)" + " ".repeat(128),
  ])("rejects %s", (background) => {
    expect(ThemeDocument.safeParse({ ...matrix, dark: { background } }).success).toBe(false);
  });

  it.each([
    { version: 2 },
    { name: "" },
    { name: "x".repeat(41) },
    { id: "../other" },
    { light: { typo: "#fff" } },
    { dark: JSON.parse('{"__proto__":"#fff"}') },
    { css: "" },
    { interface: { density: "dense" } },
    { interface: { accent: "#444" } },
    { interface: { contrast: 1.41 } },
    { interface: { translucency: -1 } },
  ])("rejects an invalid field %j", (change) => {
    expect(ThemeDocument.safeParse({ ...matrix, ...change }).success).toBe(false);
  });

  it("counts source bytes before parsing or normalizing the document", () => {
    const padded = { ...matrix, name: " ".repeat(16384) + "Foo" };
    expect(ThemeDocument.safeParse(padded).success).toBe(false);
    expect(importTheme(" ".repeat(16384) + JSON.stringify(matrix))).toMatchObject({
      error: expect.stringMatching(/16/),
    });
    expect(importTheme(JSON.stringify({ ...matrix, name: "界".repeat(6000) }))).toMatchObject({
      error: expect.stringMatching(/16/),
    });
  });

  it("explains syntax issues and points to invalid roles", () => {
    expect(importTheme("{")).toMatchObject({ error: expect.stringMatching(/JSON/) });
    expect(importTheme(JSON.stringify({ ...matrix, dark: { input: "bad" } }))).toMatchObject({
      error: expect.stringMatching(/dark.input/),
    });
  });

  it("round trips all six presets", () => {
    expect(new Set(presets.map((theme) => theme.id)).size).toBe(6);
    for (const theme of presets) {
      expect(ThemeDocument.parse(theme)).toEqual(theme);
      expect(importTheme(exportTheme(theme))).toEqual({ theme });
    }
  });
});

function luminance(value: string) {
  if (value.startsWith("#")) {
    expect(value).toHaveLength(7);
    const linear = (offset: number) => {
      const n = parseInt(value.slice(offset, offset + 2), 16) / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  }
  const [lightness = NaN, chroma = NaN, hue = NaN] = value.slice(6, -1).split(" ").map(Number);
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (n: number) => Math.min(1, Math.max(n, 0));
  return (
    0.2126 * clamp(4.076742 * l - 3.307712 * m + 0.23097 * s) +
    0.7152 * clamp(-1.268438 * l + 2.609757 * m - 0.341319 * s) +
    0.0722 * clamp(-0.004196 * l - 0.703419 * m + 1.707615 * s)
  );
}

for (const mode of ["light", "dark"] as const) {
  describe(mode, () => {
    it.each(presets)("keeps $name legible and contrast 1 identical", (theme) => {
      const resolved = resolve(ThemeDocument.parse({ ...theme, interface: { contrast: 1 } }), mode);
      expect(resolved).toEqual({ ...colors[mode], ...theme[mode] });
      const bg = luminance(resolved.background);
      const ratio = (fg: number) => (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
      expect(ratio(luminance(resolved.foreground))).toBeGreaterThanOrEqual(4.5);
      expect(ratio(luminance(resolved["muted-foreground"]))).toBeGreaterThanOrEqual(3);
    });

    it("only outputs design roles, even with unexpected runtime keys", () => {
      const theme = { ...matrix, light: { ...matrix.light, extra: "#fff" }, dark: { ...matrix.dark, extra: "#000" } };
      const palette = resolve(theme, mode);
      expect(Object.keys(palette)).toEqual(Object.keys(colors[mode]));
      expect(Object.keys(cssDeclarations(palette))).toEqual(colorRoles.map((role) => `--${role}`));
    });

    it("boosts text, dividers and inputs, including translucent dark dividers", () => {
      const boosted = resolve(ThemeDocument.parse({ ...matrix, interface: { contrast: 1.3 } }), mode);
      const softened = resolve(ThemeDocument.parse({ ...matrix, interface: { contrast: 0.8 } }), mode);
      for (const role of ["foreground", "muted-foreground", "border", "input", "muted"] as const) {
        expect(CssColor.parse(boosted[role])).not.toEqual(colors[mode][role]);
        expect(softened[role]).not.toBe(boosted[role]);
      }
      const distance = (color: string) => Math.abs(luminance(color) - luminance(colors[mode].background));
      expect(distance(boosted["muted-foreground"])).toBeGreaterThan(distance(colors[mode]["muted-foreground"]));
      expect(distance(softened["muted-foreground"])).toBeLessThan(distance(colors[mode]["muted-foreground"]));
      expect(boosted.primary).toBe(colors[mode].primary);
    });
  });
}

it("multiplies existing opacity only on chrome, card and popover", () => {
  const light = { chrome: "oklch(.8 .05 190 / 50%)", card: "#aaa", popover: "#11223380" };
  const palette = resolve(ThemeDocument.parse({ ...matrix, light, interface: { translucency: 0.5 } }), "light");
  expect(palette.chrome).toBe("oklch(0.8 0.05 190 / 0.25)");
  expect(palette.card).toMatch(/ \/ 0\.5\)$/);
  expect(parseOklch(palette.popover)?.alpha).toBeCloseTo((128 / 255) * 0.5, 6);
  expect(palette.background).toBe(colors.light.background);
});
