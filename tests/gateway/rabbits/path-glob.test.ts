import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BotToolRequestSchema } from "@matrix-os/contracts";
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

/** Whether the artifact writer's own request contract accepts this path. */
const accepted = (relPath: string) => BotToolRequestSchema.safeParse({
  toolCallId: "call_1", capability: "artifact.write", args: { relPath, content: "x", mimeType: "text/plain" },
}).success;

/**
 * One path segment from everything the artifact contract lets through: any character but `/`, `\` and NUL. The
 * weighted set makes the ones a pattern engine treats specially (line and paragraph separators, glob and regular
 * expression syntax, astral characters) show up in most runs.
 */
const segment = fc.array(fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom("\n", "\r", " ", " ", "\u0085", "\t", " ", "*", "{", "}", ",", ".", "$", "^", "(", ")", "[", "]", "|", "+", "?", "😀") },
  { weight: 2, arbitrary: fc.constantFrom(..."abcXYZ019_-") },
  { weight: 1, arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }) },
), { minLength: 1, maxLength: 8 }).map(chars => chars.join(""));
/** A file somewhere under a directory, as a path the contract accepts. */
const tail = fc.array(segment, { minLength: 1, maxLength: 4 }).map(parts => parts.join("/")).filter(path => accepted(`secrets/${path}`));
/** A directory name an owner can write in a rule. */
const directory = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);

describe("edit_path globs over every path the artifact writer accepts (Codex P0)", () => {
  it.each(["\n", "\r", " ", " "])("a recursive rule covers a file whose name holds the separator %j", separator => {
    const path = `secrets/key${separator}one.txt`;
    expect(accepted(path)).toBe(true);
    expect(matchesPathGlob("secrets/**", path)).toBe(true);
    expect(matchesPathGlob("**", path)).toBe(true);
    expect(matchesPathGlob("**/*.txt", `secrets/deep${separator}er/a.txt`)).toBe(true);
  });

  it("a recursive rule covers every accepted path below its directory, and nothing beside it", () => {
    fc.assert(fc.property(directory, tail, (dir, rest) => {
      const path = `${dir}/${rest}`;
      expect(matchesPathGlob(`${dir}/**`, path)).toBe(true);
      expect(matchesPathGlob("**", path)).toBe(true);
      expect(matchesPathGlob(`{other,${dir}}/**`, path)).toBe(true);
      expect(matchesPathGlob(`${dir}/**/*`, path)).toBe(true);
      expect(matchesPathGlob(`**/${dir}/**`, `outer/${path}`)).toBe(true);
      expect(matchesPathGlob(`${dir}x/**`, path)).toBe(false);
      expect(matchesPathGlob(`x${dir}/**`, path)).toBe(false);
    }), { numRuns: 500 });
  });

  it("a single star covers any accepted file name and never a deeper path", () => {
    fc.assert(fc.property(directory, segment.filter(name => accepted(`secrets/${name}`)), tail, (dir, name, rest) => {
      expect(matchesPathGlob(`${dir}/*`, `${dir}/${name}`)).toBe(true);
      expect(matchesPathGlob(`${dir}/*`, `${dir}/${name}/${rest}`)).toBe(false);
      expect(matchesPathGlob(`${dir}/*/**`, `${dir}/${name}/${rest}`)).toBe(true);
    }), { numRuns: 500 });
  });

  it("reads characters outside the rule grammar literally, never as pattern syntax", () => {
    fc.assert(fc.property(tail, rest => {
      // Only `*`, `{`, `}` and `,` are syntax; a path that holds them can still differ from the rule it resembles.
      const literal = ![..."*{},"].some(char => rest.includes(char));
      if (literal) expect(matchesPathGlob(`secrets/${rest}`, `secrets/${rest}`)).toBe(true);
      expect(matchesPathGlob(`secrets/${rest}`, `secrets/${rest}x`) && literal).toBe(false);
    }), { numRuns: 500 });
  });

  it("answers the longest rule against the longest path without backtracking", () => {
    // 66 recursive parts against 128 segments: a backtracking engine tries every way to split the path between them.
    const glob = `${"**/".repeat(66)}x`;
    const path = `${"a/".repeat(127)}a`;
    expect(glob.length).toBeLessThanOrEqual(200);
    expect(accepted(path)).toBe(true);
    const started = performance.now();
    expect(matchesPathGlob(glob, path)).toBe(false);
    expect(matchesPathGlob(`${"{a,b}".repeat(40)}`, "ab".repeat(20))).toBe(true);
    expect(matchesPathGlob(`${"*a".repeat(100)}`, `${"a".repeat(99)}b`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
