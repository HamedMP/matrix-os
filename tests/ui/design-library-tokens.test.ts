import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Catches shared components drifting from the host theme: resolves the shipped
// CSS the way the browser does, so a hardcoded --matrix-* color fails here.
const read = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(css: string, matches: (selector: string) => boolean): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!matches(selector!.trim())) continue;
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(name!, value!.trim());
  }
  return found;
}

function resolveVar(name: string, vars: Map<string, string>, seen: string[] = []): string | null {
  const value = vars.get(name);
  if (value === undefined || seen.includes(name)) return null;
  return resolveValue(value, vars, [...seen, name]);
}

function resolveValue(value: string, vars: Map<string, string>, seen: string[]): string | null {
  const match = /^var\(\s*(--[\w-]+)\s*(?:,([\s\S]+))?\)$/.exec(value);
  if (!match) return value.toLowerCase();
  return resolveVar(match[1]!, vars, seen) ?? (match[2] ? resolveValue(match[2].trim(), vars, seen) : null);
}

const isRoot = (selector: string) => /(^|,)\s*:root\s*$/.test(selector);
const isDark = (selector: string) => /^(:root)?(\.dark|\[data-theme(-mode)?="?dark"?\]|\[data-color-scheme="?dark"?\])/.test(selector);
const ui = declarations(read("packages/ui/src/styles.css"), isRoot);
const hosts = {
  Web: read("shell/src/app/theme-defaults.css"),
  Electron: read("desktop/src/renderer/src/design/tokens.css") + read("desktop/src/renderer/src/design/index.css"),
};

const light = {
  "--matrix-primary": "#242323", "--matrix-primary-fg": "#fafafa", "--matrix-primary-hover": "#475926",
  "--matrix-fg": "#242323", "--matrix-border": "#c8c6c6", "--matrix-popover": "#fafafa",
  "--matrix-destructive": "#ba5236", "--matrix-destructive-fg": "#fafafa", "--matrix-destructive-text": "#8f432d",
  "--matrix-success": "#288a5b",
};
const dark = { "--matrix-primary": "#fafafa", "--matrix-primary-fg": "#0d0c0c", "--matrix-destructive": "#da9481", "--matrix-success": "#5ec996" };

describe.each(Object.entries(hosts))("shared UI tokens on %s", (_name, css) => {
  const root = declarations(css, isRoot);
  it.each(Object.entries(light))("light %s is %s", (token, expected) => {
    expect(resolveVar(token, new Map([...root, ...ui]))).toBe(expected);
  });
  it.each(Object.entries(dark))("dark %s is %s", (token, expected) => {
    expect(resolveVar(token, new Map([...root, ...declarations(css, isDark), ...ui]))).toBe(expected);
  });
});

it("falls back to library values without a host theme", () => {
  for (const [token, expected] of Object.entries(light)) expect(resolveVar(token, ui)).toBe(expected);
});
