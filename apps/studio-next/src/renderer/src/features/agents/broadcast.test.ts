import { describe, expect, it } from "vitest";
import { broadcastNotice, broadcastTargets, canBroadcast, toggleSelected, BROADCAST_MAX } from "./broadcast";
import type { RunningCard } from "./running-model";

const card = (id: string, status: RunningCard["status"], slot = "primary"): RunningCard => ({
  id: `${slot}:${id}`, nodeId: id, slot, status, title: id, meta: "", harness: "claude", where: "", lastLine: null, project: null,
  workspaceId: "tws", tabId: `tt_${id}`, at: "2026-12-10T10:00:00Z",
});

describe("Broadcast to many agents (3c.6)", () => {
  it("only live agents take a message: working, needs you, idle; finished and failed ones don't", () => {
    expect(["working", "needs-you", "idle", "done", "failed"].map((status) => canBroadcast({ status: status as RunningCard["status"] }))).toEqual([true, true, true, false, false]);
  });

  it("sends to the selected live cards on their own computers, once each", () => {
    const cards = [card("a", "working"), card("b", "needs-you", "laptop"), card("c", "done"), card("d", "working")];
    expect(broadcastTargets(cards, ["primary:a", "laptop:b", "primary:c", "primary:a"])).toEqual([
      { slot: "primary", nodeId: "a", title: "a" },
      { slot: "laptop", nodeId: "b", title: "b" },
    ]);
  });

  it("toggles a card in and out of the selection and caps it", () => {
    expect(toggleSelected(["x"], "y")).toEqual(["x", "y"]);
    expect(toggleSelected(["x", "y"], "x")).toEqual(["y"]);
    const full = Array.from({ length: BROADCAST_MAX }, (_, index) => `s:${index}`);
    expect(toggleSelected(full, "s:new")).toEqual(full);
  });

  it("says how many got it, and which part failed", () => {
    expect(broadcastNotice(4, 0)).toEqual({ tone: "success", title: "Sent to 4 agents" });
    expect(broadcastNotice(1, 0)).toEqual({ tone: "success", title: "Sent to 1 agent" });
    expect(broadcastNotice(4, 1)).toEqual({ tone: "error", title: "Sent to 3 of 4 agents", body: "Some computers didn't answer. Try again for the rest." });
  });
});
