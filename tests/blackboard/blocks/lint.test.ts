// Spec 2797 → "No hex values in block code; lint fails the build." Fault caught:
// a block hard-coding a colour, which would ignore the owner's theme.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findHexColors } from "../../../packages/blocks/src/lint/no-hex";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "lint" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("token-only lint", () => {
  it("finds hex colours in any quoting", () => {
    expect(findHexColors(`const a = { color: "#fff" };`)).toEqual([{ line: 1, match: "#fff" }]);
    expect(findHexColors("background: '#E8805C'")).toHaveLength(1);
    expect(findHexColors("const c = `#12345678`;")).toHaveLength(1);
  });

  it("ignores tokens, ids and anchors", () => {
    expect(findHexColors(`color: "var(--tx)"`)).toEqual([]);
    expect(findHexColors(`href: "#main"`)).toEqual([]);
    expect(findHexColors(`id: "#n_total"`)).toEqual([]);
  });

  it("finds none in the blocks package", () => {
    const root = join(process.cwd(), "packages/blocks/src");
    const offenders = sourceFiles(root).flatMap((file) =>
      findHexColors(readFileSync(file, "utf8")).map((hit) => `${file.slice(root.length + 1)}:${hit.line} ${hit.match}`),
    );
    expect(offenders).toEqual([]);
  });
});
