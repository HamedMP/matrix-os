import { describe, expect, it } from "vitest";

import type { AgentNode } from "../../packages/contracts/src/mobile.js";
import {
  broadcastRequestFor,
  childBlockedLabel,
  childrenSheetView,
  steerModes,
} from "../../packages/contracts/src/mobile-session-agents.js";

const now = Date.parse("2026-12-09T18:00:00.000Z");
function child(id: string, status: AgentNode["status"], extra: Partial<AgentNode> = {}): AgentNode {
  return { id, name: id, status, harness: "claude", where: { label: "Main" }, startedAt: now - 120_000, ...extra };
}

describe("M3.7 Steer or queue", () => {
  it("offers Steer now, and Send to all only while children are still running", () => {
    expect(steerModes([])).toEqual([
      { mode: "now", title: "Steer now", detail: "Read at the next step · nothing is interrupted" },
    ]);
    const modes = steerModes([child("a", "working"), child("b", "needs_you"), child("c", "done")]);
    expect(modes[1]).toEqual({ mode: "all", title: "Send to all 2 children", detail: "Every child still running reads it at its next step" });
    expect(steerModes([child("a", "working")])[1]!.title).toBe("Send to all 1 child");
  });

  it("broadcasts to the live children only, at most 20", () => {
    const many = Array.from({ length: 25 }, (_, index) => child(`n${index}`, "working"));
    const request = broadcastRequestFor([...many, child("done", "done")], "  keep the timer injectable  ", "req_12345678");
    expect(request.nodeIds).toHaveLength(20);
    expect(request.nodeIds).not.toContain("done");
    expect(request).toMatchObject({ text: "keep the timer injectable", clientRequestId: "req_12345678" });
  });
});

describe("M3.9 Children", () => {
  it("counts running, needs-you and finished, and lists the blocked child first", () => {
    const view = childrenSheetView([
      child("site-redesign", "working", { lastLine: "header.tsx" }),
      child("lint", "done"),
      child("api-tests", "needs_you", { harness: "codex", lastLine: "Rewrite 2 flaky tests?" }),
      child("docs-sync", "failed"),
    ], now);
    expect(view.title).toBe("Children · 4");
    expect(view.subtitle).toBe("1 running · 1 needs you · 2 finished");
    expect(view.rows.map((row) => [row.id, row.trailing])).toEqual([
      ["api-tests", "Needs you"],
      ["site-redesign", "2m"],
      ["lint", "Done"],
      ["docs-sync", "Failed"],
    ]);
    expect(view.rows[0]).toMatchObject({ title: "api-tests · codex", detail: "Main · Rewrite 2 flaky tests?" });
  });
});

describe("M3.10 Child blocked", () => {
  it("names the child and its parent on the inline card", () => {
    expect(childBlockedLabel(child("api-tests", "needs_you"), "fix-ci")).toBe("api-tests · child of fix-ci");
  });
});
