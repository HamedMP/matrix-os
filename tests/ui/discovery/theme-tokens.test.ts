import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STUDIO_TOKENS, type StudioTokenKey } from "../../../packages/brand/src/studio/tokens.js";

const css = readFileSync(join(__dirname, "../../../packages/ui/src/discovery/discovery.css"), "utf8");
const rootBlock = css.slice(css.indexOf(".mdisc-root {"), css.indexOf("}", css.indexOf(".mdisc-root {")) + 1);
const rest = css.replace(rootBlock, "");

/**
 * #4202: Discover follows the host's dark mode. The --matrix-* colour tokens are fixed light
 * values in Web and Electron, so colours must come through the --mdisc-* variables, which map
 * the Web (shadcn) and Electron design tokens first.
 */
describe("Discover theme tokens", () => {
  it("maps every colour variable to the Web and Electron theme tokens before --matrix-*", () => {
    for (const [name, web, electron] of [
      ["--mdisc-bg", "--background", "--bg-app"],
      ["--mdisc-card", "--card", "--bg-surface"],
      ["--mdisc-fg", "--foreground", "--text-primary"],
      ["--mdisc-muted", "--muted-foreground", "--text-secondary"],
      ["--mdisc-border", "--border", "--border-default"],
    ] as const) {
      const line = rootBlock.split("\n").find((l) => l.trim().startsWith(`${name}:`)) ?? "";
      expect(line.indexOf(`var(${web}`)).toBeGreaterThan(-1);
      expect(line.indexOf(`var(${web}`)).toBeLessThan(line.indexOf(`var(${electron}`));
      expect(line.indexOf(`var(${electron}`)).toBeLessThan(line.indexOf("var(--matrix-"));
    }
  });

  it("reads no --matrix-* colour token outside the token block", () => {
    const direct = [...rest.matchAll(/var\(--matrix-([a-z-]+)/g)].map((m) => m[1]).filter((name) => !name.startsWith("font-"));
    expect(direct).toEqual([]);
  });

  it("maps the hosted tab and Team navigation to the live Studio palette", () => {
    expect(css).toMatch(/\[data-studio-v2\] \.mdisc-studio,\s*\[data-studio-v2\] \.mdisc-rail-nav \{[^}]*--mdisc-card: var\(--studio-surface-base\);[^}]*--mdisc-fg: var\(--studio-text-primary\);[^}]*--mdisc-border: var\(--studio-border-default\);/);
    expect(css).toMatch(/\.st-shell\[data-sidebar="open"\]:has\(> \.st-shell-sidebar \.mdisc-rail-nav\)[^{]+\.mdisc-studio > \.mdisc-aside \{ display: none; \}/);
    expect(css).toContain("--mdisc-ring: var(--studio-ring)");
  });

  it("keeps Team rail counts at 4.5:1 on the rail, hovered and selected rows in both modes", () => {
    const tokenOf = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start).toBeGreaterThan(-1);
      const rule = css.slice(start, css.indexOf("}", start));
      const match = /color: var\(--studio-([a-z-]+)\)/.exec(rule);
      expect(match).not.toBeNull();
      return match![1] as StudioTokenKey;
    };
    const idle = tokenOf(".mdisc-rail-nav .mdisc-nav-count");
    const selected = tokenOf('.mdisc-rail-nav .mdisc-nav-item[aria-current="page"] .mdisc-nav-count');
    for (const mode of ["light", "dark"] as const) {
      const t = STUDIO_TOKENS[mode];
      for (const bg of ["surface-chrome", "sidebar-hover"] as const) expect(contrast(t[idle], t[bg])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t[selected], t["sidebar-selected"])).toBeGreaterThanOrEqual(4.5);
    }
  });
});

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: string, bg: string): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
