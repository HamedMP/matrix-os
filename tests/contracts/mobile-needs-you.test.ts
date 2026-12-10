import { describe, expect, it } from "vitest";

import {
  MobileNeedsYouItemSchema,
  missionOnlyNeedsYou,
  needsYouAction,
  needsYouCategory,
  needsYouFilterChips,
  needsYouMeta,
  type NeedsYouCategory,
} from "../../packages/contracts/src/mobile.js";

const item = (kind: string, over: Record<string, unknown> = {}) => MobileNeedsYouItemSchema.parse({
  id: `ny_${kind}`, kind, nodeId: "node_1", agentLabel: "ws9-d2-runs", harness: "claude", computerName: "Main computer",
  title: "Claude Max is out until 14:10", detail: "Paused · work saved", actionTarget: null, at: "2026-12-09T12:00:00.000Z", ...over,
});

describe("M17.1 Needs you kinds (Figma 3326:219483)", () => {
  it("names the action for each blocked state; a Maybe never acts", () => {
    expect(needsYouAction(item("permission"))).toBe("Allow");
    expect(needsYouAction(item("question"))).toBe("Answer");
    expect(needsYouAction(item("out_of_usage"))).toBe("Move…");
    expect(needsYouAction(item("auth"))).toBe("Sign in");
    expect(needsYouAction(item("stalled"))).toBe("Nudge");
    expect(needsYouAction(item("deadlock"))).toBe("Open");
    expect(needsYouAction(item("maybe_input"))).toBeNull();
  });

  it("shows who, which harness and where", () => {
    expect(needsYouMeta(item("stalled"))).toBe("ws9-d2-runs · claude · Main");
  });

  it("adds only the kinds the WS-4 inbox does not already carry", () => {
    const kinds = missionOnlyNeedsYou(["permission", "question", "auth", "out_of_usage", "stalled", "deadlock", "maybe_input"].map((kind) => item(kind)));
    expect(kinds.map((i) => i.kind)).toEqual(["auth", "out_of_usage", "stalled", "deadlock", "maybe_input"]);
  });

  it("files inbox and mission kinds into the filter chips, showing only the ones present", () => {
    const categories: NeedsYouCategory[] = ["approval", "permission", "question", "out_of_usage", "stalled", "wait_cycle"].map(needsYouCategory);
    expect(categories).toEqual(["permissions", "permissions", "questions", "usage", "stalled", "stalled"]);
    expect(needsYouFilterChips(["permissions", "questions", "usage", "permissions"])).toEqual([
      { id: "all", label: "All 4" },
      { id: "permissions", label: "Permissions" },
      { id: "questions", label: "Questions" },
      { id: "usage", label: "Usage" },
    ]);
  });
});
