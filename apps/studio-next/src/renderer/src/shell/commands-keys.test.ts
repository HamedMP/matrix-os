import { describe, expect, it } from "vitest";
import { isChord } from "./commands";

describe("which command keys still work while typing", () => {
  it("chords and function keys do; plain and shift-only keys are text", () => {
    expect(isChord("mod+k")).toBe(true);
    expect(isChord("ctrl+shift+d")).toBe(true);
    expect(isChord("f2")).toBe(true);
    expect(isChord("shift+f10")).toBe(true);
    expect(isChord("shift+?")).toBe(false);
    expect(isChord("f")).toBe(false);
  });
});
