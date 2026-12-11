import fc from "fast-check";

import {
  STALE_AFTER_MS,
  computerCardCaption,
  computerCardStatus,
  formatBadgeCount,
  mapWithConcurrency,
  sessionStatusFromTerminal,
  studioSubtitle,
  studioTotals,
  summaryAgeLabel,
  type ComputerSummary,
  type StudioComputer,
} from "../../lib/studio/model";

const computer = (over: Partial<StudioComputer> = {}): StudioComputer => ({
  id: "alice:primary",
  handle: "alice",
  slot: "primary",
  label: "Main Computer",
  kind: "customer",
  availability: "available",
  baseUrl: "https://app.matrix-os.com/vm/alice",
  ...over,
});

const summary = (over: Partial<ComputerSummary> = {}): ComputerSummary => ({
  computerId: "alice:primary",
  running: 0,
  needsYou: 0,
  sessions: [],
  asOf: 1_000,
  ...over,
});

describe("studio model", () => {
  it("caps the badge at 99+ and hides zero", () => {
    expect(formatBadgeCount(0)).toBe("");
    expect(formatBadgeCount(7)).toBe("7");
    expect(formatBadgeCount(99)).toBe("99");
    expect(formatBadgeCount(100)).toBe("99+");
    fc.assert(fc.property(fc.integer({ min: -5, max: 100_000 }), (n) => {
      const label = formatBadgeCount(n);
      return n <= 0 ? label === "" : label.length <= 3;
    }));
  });

  it("derives computer status from availability first, then work", () => {
    expect(computerCardStatus(computer({ availability: "unavailable" }), { kind: "ok", summary: summary({ running: 3 }) })).toBe("offline");
    expect(computerCardStatus(computer({ availability: "starting" }), { kind: "loading" })).toBe("reconnecting");
    expect(computerCardStatus(computer(), { kind: "ok", summary: summary({ running: 2 }) })).toBe("working");
    expect(computerCardStatus(computer(), { kind: "ok", summary: summary() })).toBe("online");
    expect(computerCardStatus(computer(), { kind: "error" })).toBe("reconnecting");
  });

  it("never captions an unknown summary as nothing running", () => {
    expect(computerCardCaption("online", { kind: "loading" })).toBe("Checking…");
    expect(computerCardCaption("online", { kind: "ok", summary: summary() })).toBe("Nothing running");
    expect(computerCardCaption("working", { kind: "ok", summary: summary({ running: 7 }) })).toBe("7 running");
    expect(computerCardCaption("offline", { kind: "ok", summary: summary() })).toBe("Offline");
    expect(computerCardCaption("sleeping", { kind: "loading" })).toBe("Asleep");
    expect(computerCardCaption("reconnecting", { kind: "error" })).toBe("Can't reach");
  });

  it("sums totals only over known summaries and says when some are unknown", () => {
    const totals = studioTotals([
      { kind: "ok", summary: summary({ running: 7, needsYou: 1 }) },
      { kind: "ok", summary: summary({ running: 3, needsYou: 1 }) },
    ]);
    expect(totals).toEqual({ running: 10, needsYou: 2, known: 2, unknown: 0 });
    expect(studioSubtitle(totals)).toBe("10 running · 2 need you");
    expect(studioSubtitle({ running: 0, needsYou: 0, known: 2, unknown: 0 })).toBe("Nothing running");
    expect(studioSubtitle({ running: 1, needsYou: 1, known: 1, unknown: 0 })).toBe("1 running · 1 needs you");
    expect(studioSubtitle({ running: 0, needsYou: 0, known: 0, unknown: 2 })).toBe("Checking computers…");
    expect(studioSubtitle({ running: 0, needsYou: 0, known: 1, unknown: 1 })).toBe("Nothing running · 1 computer not answering");
    expect(studioSubtitle({ running: 0, needsYou: 0, known: 0, unknown: 0 })).toBe("No computers yet");
  });

  it("marks a summary stale after 60 s", () => {
    expect(summaryAgeLabel(1_000, 1_000 + STALE_AFTER_MS - 1)).toBeNull();
    expect(summaryAgeLabel(1_000, 1_000 + 2 * 60_000)).toBe("as of 2m");
    expect(summaryAgeLabel(1_000, 1_000 + 3 * 3_600_000)).toBe("as of 3h");
  });

  it("maps terminal states to session states", () => {
    expect(sessionStatusFromTerminal({ status: "active", visualStatus: "running" })).toBe("working");
    expect(sessionStatusFromTerminal({ status: "active", visualStatus: "idle" })).toBe("idle");
    expect(sessionStatusFromTerminal({ status: "exited", visualStatus: "idle" })).toBe("done");
    expect(sessionStatusFromTerminal({ status: "degraded", visualStatus: "waiting" })).toBe("failed");
  });

  it("never runs more than the limit at once and keeps result order", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 30 }), fc.integer({ min: 1, max: 8 }), async (delays, limit) => {
      let inFlight = 0;
      let peak = 0;
      const results = await mapWithConcurrency(delays, limit, async (delay, index) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, delay));
        inFlight -= 1;
        return index;
      });
      return peak <= limit && results.every((value, index) => value.status === "fulfilled" && value.value === index);
    }), { numRuns: 25 });
  });
});
