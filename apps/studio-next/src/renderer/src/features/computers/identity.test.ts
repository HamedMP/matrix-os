import { describe, expect, it } from "vitest";
import { toStudioComputers } from "@/platform/computers";
import { applyOverrides, parseOverrides } from "./identity";

describe("section 89 identity overrides", () => {
  it("keeps only known emoji and colours for safe slots", () => {
    const raw = JSON.stringify({ primary: { emoji: "🐙", color: "brown" }, "bad slot": { emoji: "🐙", color: "brown" }, x: { emoji: "<img>", color: "brown" }, y: { emoji: "🐙", color: "red" } });
    expect(parseOverrides(raw)).toEqual({ primary: { emoji: "🐙", color: "brown" } });
    expect(parseOverrides("not json")).toEqual({});
  });
  it("applies a chosen identity and returns the same array when nothing changes", () => {
    const computers = toStudioComputers([{ runtimeSlot: "primary", availability: "available" }]);
    expect(applyOverrides(computers, {})).toBe(computers);
    expect(applyOverrides(computers, { primary: { emoji: "🐙", color: "brown" } })[0]?.identity).toEqual({ emoji: "🐙", color: "brown" });
    const same = applyOverrides(computers, { primary: computers[0]!.identity });
    expect(same).toBe(computers);
  });
});
