// Outcome: every Studio color comes from the Figma tokens, so Light/Dark and rollback stay consistent.
// Fault detected: a hex/rgb()/hsl() literal added to a Studio UI file.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../packages/ui/src/studio");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(tsx?|css)$/.test(name) ? [full] : [];
  });
}

describe("packages/ui/src/studio", () => {
  it("contains no raw colors", () => {
    const list = files(root);
    expect(list.length).toBeGreaterThan(5);
    const offenders = list.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(text) ? [path.relative(root, file)] : [];
    });
    expect(offenders).toEqual([]);
  });
});
