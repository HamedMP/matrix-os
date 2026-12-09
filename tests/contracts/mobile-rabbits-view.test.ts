import { describe, expect, it } from "vitest";

import { rabbitCardSpend, rabbitGallerySummary, rabbitRowFromWs6, type RabbitRow } from "../../packages/contracts/src/mobile.js";

const row = (over: Partial<RabbitRow> = {}): RabbitRow => ({
  id: "rb", computerId: "a:primary", name: "Pixel", career: "Frontend engineer", state: "working", stateWord: "Working",
  where: "Main computer", today: "—", blockingNeed: null, revision: 1, asOf: 0, spendMicroUsd: null, ...over,
});

describe("M6.1 Rabbits gallery (Figma 3224:6901)", () => {
  it("shows each card's spend today as a bare amount, or nothing when unknown", () => {
    expect(rabbitCardSpend(row({ spendMicroUsd: 400_000 }))).toBe("$0.40");
    expect(rabbitCardSpend(row({ spendMicroUsd: 2_100_000 }))).toBe("$2.10");
    expect(rabbitCardSpend(row())).toBeNull();
  });

  it("summarises the gallery like the frame: count, working, needs you, spend today", () => {
    const rows = [
      row({ state: "needs_you", spendMicroUsd: 400_000 }),
      row({ state: "working", spendMicroUsd: 1_200_000 }),
      row({ state: "working", spendMicroUsd: 2_100_000 }),
      row({ state: "idle", spendMicroUsd: 300_000 }),
      row({ state: "idle", spendMicroUsd: 400_000 }),
    ];
    expect(rabbitGallerySummary(rows)).toBe("5 rabbits · 2 working · 1 needs you · $4.40 today");
  });

  it("leaves out parts that are zero or unknown, and reads one rabbit in the singular", () => {
    expect(rabbitGallerySummary([row({ state: "idle" })])).toBe("1 rabbit");
    expect(rabbitGallerySummary([])).toBe("No rabbits yet");
  });

  it("keeps the measured spend from the WS-6 wire, and none for a plan-paid rabbit", () => {
    const wire = {
      rabbitId: "rb_1", handle: "pixel", name: "Pixel", career: "Designer", status: { state: "working", asOf: "2026-12-08T02:00:00.000Z" },
      home: { computerId: null, label: "Main Computer" }, revision: 1,
    };
    expect(rabbitRowFromWs6("a:primary", { ...wire, today: { kind: "usd", microUsd: 420_000 } } as never).spendMicroUsd).toBe(420_000);
    expect(rabbitRowFromWs6("a:primary", { ...wire, today: { kind: "paid_through", account: "Claude Max" } } as never).spendMicroUsd).toBeNull();
  });
});
