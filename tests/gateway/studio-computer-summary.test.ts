// Outcome: a computer row's counts match what really runs there. Faults detected: finished tabs
// counted as running, collaborator tabs leaking into the owner's counts, agent status ignored, a
// non-increasing revision, internal error text reaching the client.
import { describe, expect, it, vi } from "vitest";
import { StudioComputerSummarySchema } from "@matrix-os/contracts/studio";
import { createStudioSummaryHandler } from "../../packages/gateway/src/studio/computer-summary";

const ws = (id: string, tabs: Array<{ id: string; status: string; accessScope?: string }>) => ({ id, tabs });
const key = (w: string, t: string) => `${w}:${t}`;

describe("studio.computerSummary handler", () => {
  it("counts live owner tabs and their agent states", async () => {
    const statuses = new Map([
      [key("tws_a", "tt_1"), { status: "working" }],
      [key("tws_a", "tt_2"), { status: "blocked" }],
      [key("tws_a", "tt_3"), { status: "error" }],
    ]);
    const handler = createStudioSummaryHandler({
      terminalWorkspaces: { listWorkspaces: async () => [ws("tws_a", [
        { id: "tt_1", status: "running", accessScope: "owner" },
        { id: "tt_2", status: "running", accessScope: "owner" },
        { id: "tt_3", status: "running", accessScope: "owner" },
        { id: "tt_4", status: "exited", accessScope: "owner" },
        { id: "tt_5", status: "failed", accessScope: "owner" },
        { id: "tt_6", status: "running", accessScope: "collaborator" },
      ])] },
      terminalEvents: { list: async () => statuses as never },
      version: "0.1.33",
      now: () => Date.parse("2026-12-08T02:00:00Z"),
    });
    const result = await handler();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(StudioComputerSummarySchema.parse(result.summary).terminals).toEqual({ total: 3, working: 1, needsYou: 1, failed: 2 });
  });

  it("revision strictly increases even within one millisecond", async () => {
    const handler = createStudioSummaryHandler({
      terminalWorkspaces: { listWorkspaces: async () => [] },
      terminalEvents: { list: async () => new Map() },
      version: "0.1.33",
      now: () => 1_000,
    });
    const a = await handler();
    const b = await handler();
    expect(a.ok && b.ok && b.summary.revision > a.summary.revision).toBe(true);
  });

  it("failure returns a generic unavailable with no internal detail", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handler = createStudioSummaryHandler({
      terminalWorkspaces: { listWorkspaces: async () => { throw new Error("EACCES /home/matrix/secret"); } },
      terminalEvents: { list: async () => new Map() },
      version: "0.1.33",
    });
    await expect(handler()).resolves.toEqual({ ok: false, error: "unavailable" });
  });
});
