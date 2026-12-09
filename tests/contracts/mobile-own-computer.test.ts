import { describe, expect, it } from "vitest";

import { OWN_COMPUTER_CHOICE } from "../../packages/contracts/src/mobile-own-computer.js";

describe("M1.5 Where should agents run? (own compute first)", () => {
  it("offers your own computer through matrix-node, free, and never a Matrix cloud computer", () => {
    expect(OWN_COMPUTER_CHOICE.title).toBe("Where should agents run?");
    expect(OWN_COMPUTER_CHOICE.subtitle).toBe("Free on your own computer · change any time");
    expect(OWN_COMPUTER_CHOICE.option).toEqual({
      title: "Use your own computer",
      badge: "Free",
      detail: "Your Mac, a Linux box, a Raspberry Pi or a server joins with matrix-node.",
      points: ["Runs while that computer is awake", "Uses your own subscriptions: Claude, Codex and more"],
    });
    expect(OWN_COMPUTER_CHOICE.steps).toBe("On that computer, install matrix-node and run matrix-node pair. Then scan or type its code here.");
    expect(OWN_COMPUTER_CHOICE.action).toBe("Add a computer");
    const copy = JSON.stringify(OWN_COMPUTER_CHOICE).toLowerCase();
    expect(copy).not.toContain("cloud");
    expect(copy).not.toContain("free matrix computer");
  });
});
