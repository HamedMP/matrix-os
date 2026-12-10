import { describe, expect, it } from "vitest";
import type { TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import { hitStatus, lineLabel, mergeHits, searchSummary, sinceDayAgo, splitMatch, type ComputerAnswer } from "./model";

const hit = (tabId: string, status: TerminalSearchHit["entry"]["status"], lineNumber = 4): TerminalSearchHit => ({
  entry: { ref: { workspaceId: "tws", tabId }, name: tabId, space: "main", number: 2, localAddress: "main/2", status, statusAt: "2026-12-10T10:00:00Z", cwd: "projects", updatedAt: "2026-12-10T10:00:00Z" },
  lineNumber, line: "Error: connect ECONNREFUSED 10.0.0.12:5432", before: ["retry 3/3"], after: [],
});

describe("Search all terminal output (3c.5)", () => {
  it("lists every computer's hits in computer order, failing first, and keeps which computer each came from", () => {
    const answers: Record<string, ComputerAnswer> = {
      laptop: { state: "ok", hits: [hit("b", "running")], partial: false },
      primary: { state: "ok", hits: [hit("a", "idle"), hit("c", "error")], partial: false },
    };
    const rows = mergeHits(answers, ["primary", "laptop"], "all");
    expect(rows.map((row) => `${row.slot}:${row.hit.entry.ref.tabId}`)).toEqual(["primary:c", "primary:a", "laptop:b"]);
    expect(mergeHits(answers, ["primary", "laptop"], "laptop").map((row) => row.hit.entry.ref.tabId)).toEqual(["b"]);
  });

  it("never says No matches when nothing was searched, and counts computers that answered", () => {
    expect(searchSummary({ primary: { state: "error" } }, 1)).toBe("No computers reachable · Retry");
    expect(searchSummary({ primary: { state: "ok", hits: [hit("a", "idle")], partial: false }, laptop: { state: "error" } }, 2)).toBe("1 match · 1 computer · Searched 1 of 2 computers");
    expect(searchSummary({ primary: { state: "ok", hits: [], partial: true } }, 1)).toBe("No matches · Incomplete results");
  });

  it("splits a line around the literal match, any case", () => {
    expect(splitMatch("curl: (7) econnrefused localhost", "ECONNREFUSED")).toEqual(["curl: (7) ", "econnrefused", " localhost"]);
    expect(splitMatch("nothing here", "zzz")).toEqual(["nothing here", "", ""]);
  });

  it("formats line numbers and maps terminal states to status marks", () => {
    expect(lineLabel(1284)).toBe("line 1,284");
    expect(["working", "blocked", "error", "exited", "done", "running", "idle"].map((status) => hitStatus(status as TerminalSearchHit["entry"]["status"])))
      .toEqual(["working", "needs-you", "failed", "idle", "done", "idle", "idle"]);
  });

  it("Last 24 h asks for output since a day ago", () => {
    expect(sinceDayAgo(new Date("2026-12-10T10:00:00.000Z"))).toBe("2026-12-09T10:00:00.000Z");
  });
});
