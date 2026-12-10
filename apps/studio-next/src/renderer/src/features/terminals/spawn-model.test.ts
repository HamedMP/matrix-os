import { describe, expect, it } from "vitest";
import { SpawnRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { labelsFromChips, newRequestId, placementFor, SPAWN_HARNESS_OPTIONS, validSpawnName } from "./spawn-model";

describe("80.1 Open new… model", () => {
  it("turns label chips into gateway label keys and drops the ones that can't be keys", () => {
    expect(labelsFromChips(["frontend", "ENG-812", "  two words ", "9lives", ""])).toEqual({ frontend: "", "eng-812": "", "two-words": "" });
  });

  it("splits beside the parent only on the parent's own computer", () => {
    expect(placementFor("split_right", true)).toBe("right");
    expect(placementFor("split_below", true)).toBe("down");
    expect(placementFor("split_right", false)).toBe("tab");
    expect(placementFor("space", true)).toBe("tab");
    expect(placementFor("computer", true)).toBe("tab");
  });

  it("builds a request the gateway schema accepts for every offered agent", () => {
    for (const option of SPAWN_HARNESS_OPTIONS) {
      const request = { target: "split_right", computerId: "primary", harness: option.value, name: "site-redesign", labels: labelsFromChips(["frontend"]), background: true, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: newRequestId() };
      expect(SpawnRequestSchema.safeParse(request).success).toBe(true);
    }
  });

  it("needs a short name without control characters", () => {
    expect(validSpawnName("site-redesign")).toBe(true);
    expect(validSpawnName("")).toBe(false);
    expect(validSpawnName("x".repeat(65))).toBe(false);
    expect(validSpawnName("a\u0007b")).toBe(false);
  });
});
