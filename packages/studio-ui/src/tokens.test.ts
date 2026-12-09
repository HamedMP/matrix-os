import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Guards the design-system contract: every Figma colour has a Light and a Dark value, the generated
// CSS matches the JSON, and components never hard-code a colour (tokens only).
const root = resolve(__dirname, "..");
const tokens = JSON.parse(readFileSync(join(root, "design/figma-tokens.json"), "utf8")) as {
  color: Record<string, { light?: string; dark?: string }>;
};
const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("studio-ui tokens", () => {
  it("gives every colour a valid Light and Dark value", () => {
    const bad = Object.entries(tokens.color).filter(([, value]) => !HEX.test(value.light ?? "") || !HEX.test(value.dark ?? ""));
    expect(bad.map(([name]) => name)).toEqual([]);
  });

  it("keeps tokens.css in step with figma-tokens.json", () => {
    expect(() => execFileSync(process.execPath, [join(root, "scripts/gen-tokens.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("uses tokens instead of hex colours in components", () => {
    const offenders = [...sources(join(root, "src/components")), ...sources(join(root, "src/foundations"))].flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ file, line: index + 1, text: line }))
        .filter(({ text }) => /#[0-9a-f]{3,8}\b/i.test(text) && !text.trim().startsWith("//") && !text.trim().startsWith("*")),
    );
    expect(offenders.map(({ file, line }) => `${file}:${line}`)).toEqual([]);
  });
});
