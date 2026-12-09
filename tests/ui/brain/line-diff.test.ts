import { describe, expect, it } from "vitest";
import { lineDiff } from "../../../packages/ui/src/brain/line-diff";

describe("Brain conflict line diff", () => {
  it("marks lines only in mine as removed and only in theirs as added", () => {
    const diff = lineDiff("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(diff.truncated).toBe(false);
    expect(diff.lines).toEqual([
      { kind: "same", text: "a" }, { kind: "remove", text: "b" }, { kind: "add", text: "B" },
      { kind: "same", text: "c" }, { kind: "same", text: "d" }, { kind: "add", text: "e" },
    ]);
  });

  it("reconstructs both sides exactly", () => {
    const mine = "x\ny\nz\nshared\nmine only";
    const theirs = "y\nshared\ntheirs only\nz";
    const { lines } = lineDiff(mine, theirs);
    expect(lines.filter((line) => line.kind !== "add").map((line) => line.text).join("\n")).toBe(mine);
    expect(lines.filter((line) => line.kind !== "remove").map((line) => line.text).join("\n")).toBe(theirs);
  });

  it("returns only same lines for identical text and caps long inputs", () => {
    expect(lineDiff("same\ntext", "same\ntext").lines.every((line) => line.kind === "same")).toBe(true);
    const long = Array.from({ length: 2_500 }, (_, n) => `line ${n}`).join("\n");
    const diff = lineDiff(long, `${long}\nextra`);
    expect(diff.truncated).toBe(true);
    expect(diff.lines.length).toBe(2_000);
  });
});
