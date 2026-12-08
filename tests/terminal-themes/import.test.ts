import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TerminalThemeSchema } from "@matrix-os/contracts/terminal-themes";
import { parseBase16, parseGhosttyTheme, parseItermColors, parsePlistXml, parseThemeFile } from "@matrix-os/terminal-themes";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const valid = (theme: unknown) => TerminalThemeSchema.omit({ id: true }).safeParse(theme).success;

describe("theme import parsers", () => {
  it("Ghostty: palette, background, foreground, cursor and selection round-trip", () => {
    const theme = parseGhosttyTheme(fixture("sample-night.ghostty"), "Sample Night");
    expect(theme).toMatchObject({ name: "Sample Night", base: "dark", background: "#1D1F21", foreground: "#C5C8C6", selection: "#373B41", source: "imported" });
    expect(theme.palette.brightWhite).toBe("#EAEAEA");
    expect(valid(theme)).toBe(true);
  });

  it("Ghostty config-file includes and theme paths outside the fixed directories are not followed", () => {
    // The fixture names /etc/passwd and ../../outside; parsing reads only this text.
    const theme = parseGhosttyTheme(fixture("sample-night.ghostty"), "x");
    expect(JSON.stringify(theme)).not.toMatch(/passwd|outside/);
  });

  it(".itermcolors: components scale to #rrggbb", () => {
    const theme = parseItermColors(fixture("sample-light.itermcolors"), "Sample Light");
    expect(theme).toMatchObject({ base: "light", background: "#FDF6E3", foreground: "#586E75" });
    expect(theme.palette.red).toBe("#CC6666");
    expect(valid(theme)).toBe(true);
  });

  it("Base16 YAML maps base00–base0F to ANSI", () => {
    const theme = parseBase16(fixture("sample-ocean.yaml"), "x");
    expect(theme).toMatchObject({ name: "Sample Ocean", background: "#2B303B", foreground: "#C0C5CE" });
    expect(theme.palette.red).toBe("#BF616A");
    expect(valid(theme)).toBe(true);
  });

  // Fault detected (review of #4092): single-quoted YAML values were kept with their quotes and refused.
  it("Base16 YAML accepts single-quoted, double-quoted and plain values", () => {
    const keys = ["00", "01", "02", "03", "04", "05", "06", "07", "08", "09", "0A", "0B", "0C", "0D", "0E", "0F"];
    const yaml = ["scheme: 'Ocean'", ...keys.map((k, i) => `base${k}: ${i % 3 === 0 ? `'2b303b'` : i % 3 === 1 ? `"c0c5ce"` : "65737e"}`)].join("\n");
    const theme = parseBase16(yaml, "ocean");
    expect(theme.name).toBe("Ocean");
    expect(theme.background).toBe("#2B303B");
    expect(valid(theme)).toBe(true);
  });

  // Fault detected (review of #4092): `&`, `*` and `!` inside quoted values were taken for YAML anchors, aliases and tags.
  it("Base16 YAML keeps quoted names with &, * and #; anchors, aliases and tags outside quotes stay refused", () => {
    const sample = fixture("sample-ocean.yaml");
    expect(parseBase16(sample.replace(`scheme: "Sample Ocean"`, `scheme: "Ocean & Night"`), "x").name).toBe("Ocean & Night");
    expect(parseBase16(sample.replace(`scheme: "Sample Ocean"`, `scheme: 'Stars * Bang!' # comment`), "x").name).toBe("Stars * Bang!");
    expect(parseBase16(sample.replace(`scheme: "Sample Ocean"`, `scheme: "Ocean #1"`), "x").name).toBe("Ocean #1");
    expect(() => parseBase16(sample.replace(`scheme: "Sample Ocean"`, "scheme: &name Ocean"), "x")).toThrow(expect.objectContaining({ reason: "unsafe" }));
    expect(() => parseBase16(sample.replace(`base00: "2b303b"`, "base00: !!str 2b303b"), "x")).toThrow(expect.objectContaining({ reason: "unsafe" }));
    expect(() => parseBase16(sample.replace(`base00: "2b303b"`, "base00: *colour"), "x")).toThrow(expect.objectContaining({ reason: "unsafe" }));
  });

  it("rejects a 2MiB file", () => {
    expect(parseThemeFile("big.itermcolors", "x".repeat(2 * 1024 * 1024))).toEqual({ ok: false, fileName: "big.itermcolors", reason: "too_large" });
  });

  it("rejects a billion-laughs plist and a 1000-deep plist", () => {
    const laughs = `<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY a "lol"><!ENTITY b "&a;&a;&a;">]><plist><string>&b;</string></plist>`;
    expect(() => parsePlistXml(laughs)).toThrow(expect.objectContaining({ reason: "unsafe" }));
    const deep = `<plist>${"<array>".repeat(1_000)}${"</array>".repeat(1_000)}</plist>`;
    expect(() => parsePlistXml(deep)).toThrow(expect.objectContaining({ reason: "unsafe" }));
    expect(() => parseBase16(`base00: &anchor "000000"\nbase05: *anchor`, "x")).toThrow();
  });

  it("bad file is listed with a reason; others import", () => {
    const results = [
      parseThemeFile("good.yaml", fixture("sample-ocean.yaml")),
      parseThemeFile("notes.txt", "hello world"),
      parseThemeFile("broken.itermcolors", "<?xml version=\"1.0\"?><plist><dict><key>x</key>"),
    ];
    expect(results.map((result) => result.ok)).toEqual([true, false, false]);
    expect(results[1]).toMatchObject({ reason: "unsupported" });
  });

  it("the import code never uses DOMParser (Web parses with the shared parser)", () => {
    const dir = join(process.cwd(), "packages/terminal-themes/src/import");
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), "utf8")).not.toMatch(/new DOMParser|DOMParser\(|eval\(|new Function/);
  });

  it("parses 100 themes in under 200ms", () => {
    const files = [fixture("sample-night.ghostty"), fixture("sample-light.itermcolors"), fixture("sample-ocean.yaml")];
    const names = ["a.ghostty", "b.itermcolors", "c.yaml"];
    parseThemeFile(names[0]!, files[0]!);
    const started = performance.now();
    for (let i = 0; i < 100; i += 1) expect(parseThemeFile(names[i % 3]!, files[i % 3]!).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
