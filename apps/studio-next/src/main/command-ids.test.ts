import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every control that runs a command by id (`run("x")`, `runNamed("x")` from `useRunCommand`)
 * names a command some feature or the shell registers, unless it checks `hasCommand("x")` first.
 * A dead id used to show "Not built yet"; now it is a test failure (scaffold round 2, item 5).
 * Static on purpose: the registry is built with import.meta.glob and pulls in every feature.
 */
const ROOT = resolve(__dirname, "../renderer/src");
const MENU = resolve(__dirname, "menu.ts");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sources(ROOT).map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }));
const ID = "[a-z][a-z0-9-]*(?:\\.[a-z0-9-]+)+";

/** Ids registered as commands: `id: "x"` and template ids (`tab.go-${n}`) as prefixes. */
const registered = new Set<string>();
const prefixes: string[] = [];
for (const { text } of files) {
  for (const match of text.matchAll(new RegExp(`\\bid: "(${ID})"`, "g"))) registered.add(match[1]!);
  for (const match of text.matchAll(/\bid: `([a-z][a-z0-9.-]*)\$\{/g)) prefixes.push(match[1]!);
}
const isRegistered = (id: string) => registered.has(id) || prefixes.some((prefix) => id.startsWith(prefix));

describe("command ids named by controls", () => {
  it("finds the registry", () => {
    expect(registered.has("chat.new")).toBe(true);
    expect(registered.has("terminal.new")).toBe(true);
  });

  it("every run-by-id call names a registered command (or is gated by hasCommand)", () => {
    const missing: string[] = [];
    for (const { path, text } of files) {
      if (/features\/chat\/Fixture/.test(path)) continue; // ?fixture=figma captures only
      for (const match of text.matchAll(new RegExp(`\\b(?:run|runNamed)\\("(${ID})"\\)`, "g"))) {
        const id = match[1]!;
        const gated = text.includes(`hasCommand("${id}")`) || text.includes(`command.id === "${id}"`);
        if (isRegistered(id) || gated) continue;
        missing.push(`${path}: ${id}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every native menu item names a registered command", () => {
    const menu = readFileSync(MENU, "utf8");
    const ids = [...menu.matchAll(new RegExp(`\\b(?:id|command): "(${ID})"`, "g"))].map((match) => match[1]!);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.filter((id) => !isRegistered(id))).toEqual([]);
  });
});
