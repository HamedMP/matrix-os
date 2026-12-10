import { describe, expect, it } from "vitest";
import {
  TERMINAL_GOTO_FILTERS,
  matchesTerminalGotoFilter,
  terminalGotoStatus,
} from "@matrix-os/ui/terminal-search";

describe("the shared terminal goto state filter", () => {
  it("keeps the picker and its Herdr shortcuts on the same choices", () => {
    expect(TERMINAL_GOTO_FILTERS.map(({ key, value }) => [key, value])).toEqual([
      ["a", "all"], ["b", "needs-you"], ["w", "working"], ["i", "idle"], ["d", "done"],
    ]);
  });

  it("moves a result from Done to Idle when the live turn has been seen", () => {
    const status = terminalGotoStatus({ directory: "done", live: "idle" });
    expect(matchesTerminalGotoFilter("done", status)).toBe(false);
    expect(matchesTerminalGotoFilter("idle", status)).toBe(true);
  });

  it("keeps failures and blocked terminals together under Needs you", () => {
    const statuses = [
      terminalGotoStatus({ directory: "error" }),
      terminalGotoStatus({ live: "failed" }),
      terminalGotoStatus({ directory: "blocked" }),
    ];
    expect(statuses.every((status) => matchesTerminalGotoFilter("needs-you", status))).toBe(true);
    expect(statuses.some((status) => matchesTerminalGotoFilter("done", status))).toBe(false);
  });

  it("keeps compatibility with explicit directory states when live facts are absent", () => {
    expect(terminalGotoStatus({ directory: "idle" })).toBe("idle");
    expect(terminalGotoStatus({ directory: "working", live: null })).toBe("working");
    expect(terminalGotoStatus({ directory: "done" })).toBe("done");
    expect(terminalGotoStatus({ directory: "running", live: "working" })).toBe("working");
  });

  it("keeps unclassified terminals and ended rows out of specific filters", () => {
    for (const status of [
      terminalGotoStatus({}),
      terminalGotoStatus({ directory: "running" }),
      terminalGotoStatus({ directory: "exited", live: "done" }),
    ]) {
      expect(matchesTerminalGotoFilter("all", status)).toBe(true);
      expect(TERMINAL_GOTO_FILTERS.slice(1).some(({ value }) => matchesTerminalGotoFilter(value, status))).toBe(false);
    }
  });
});
