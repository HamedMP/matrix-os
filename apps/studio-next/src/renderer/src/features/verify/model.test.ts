import { describe, expect, it } from "vitest";
import { checksSummary, parentFolder, resultLine, splitHits } from "./model";

describe("verify panels", () => {
  it("marks hits in trimmed lines without shifting them", () => {
    expect(splitHits("socket.once(\"close\")", [[4, 15]], 4)).toEqual([
      { text: "socket.once", hit: true },
      { text: "(\"close\")", hit: false },
    ]);
    expect(splitHits("abc", [[1, 2], [1, 3], [9, 10]])).toEqual([{ text: "a", hit: false }, { text: "b", hit: true }, { text: "c", hit: false }]);
  });

  it("says how many results and why they are partial", () => {
    expect(resultLine({ status: "ok", engine: "ripgrep", files: [{ path: "a", matches: [] }, { path: "b", matches: [] }], total: 5, truncated: false, timedOut: false })).toBe("5 results in 2 files");
    expect(resultLine({ status: "ok", engine: "basic", files: [], total: 1, truncated: false, timedOut: true })).toBe("1 result in 0 files · stopped after 3 s");
    expect(resultLine({ status: "unavailable", reason: "regex_needs_ripgrep" })).toMatch(/ripgrep/);
  });

  it("summarises checks with failures first", () => {
    expect(checksSummary([{ state: "passed" }, { state: "failed" }, { state: "running" }])).toEqual({ label: "1 failing", tone: "failed" });
    expect(checksSummary([{ state: "passed" }, { state: "queued" }])).toEqual({ label: "running", tone: "working" });
    expect(parentFolder("projects/kiki/src/a.ts")).toBe("projects/kiki/src");
  });
});
