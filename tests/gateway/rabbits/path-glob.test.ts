import { describe, expect, it } from "vitest";
import { matchesPathGlob } from "../../../packages/gateway/src/rabbits/action-policy.js";

describe("edit_path glob commas (Codex P0)", () => {
  it.each([
    // A comma outside braces is a literal character in the file name, never an alternation.
    ["notes/a,b.md", "notes/a,b.md", true],
    ["notes/a,b.md", "notes/a", false],
    ["notes/a,b.md", "b.md", false],
    ["secrets/**,docs", "docs", false],
    // Inside one brace group a comma separates alternatives.
    ["{docs,specs}/**", "docs/x.md", true],
    ["{docs,specs}/**", "src/x.md", false],
    // Braces are literal when nested or unbalanced; an unclosed group matches nothing.
    ["{docs,specs", "docs", false],
  ])("%s matches %s: %s", (glob, path, expected) => {
    expect(matchesPathGlob(glob, path)).toBe(expected);
  });
});
