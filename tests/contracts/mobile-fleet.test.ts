import { describe, expect, it } from "vitest";

import {
  fleetAccountBadge,
  fleetAccountWindow,
  fleetComputerLine,
  fleetComputerStatus,
  fleetMoveCount,
  fleetStripChips,
  fleetSubtitle,
  MobileFleetSnapshotSchema,
  type MobileFleetSnapshot,
} from "../../packages/contracts/src/mobile.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const snapshot: MobileFleetSnapshot = MobileFleetSnapshotSchema.parse({
  computers: [
    { computerId: "a:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: at(0), queuedCount: 0, saturatedSince: null },
    { computerId: "a:build", name: "build-server", state: "saturated", cpuPct: 98, ramPct: 94, lastSeenAt: at(0), queuedCount: 3, saturatedSince: at(-4) },
    { computerId: "a:kiki", name: "kiki-staging", state: "offline", cpuPct: null, ramPct: null, lastSeenAt: at(-12), queuedCount: 0, saturatedSince: null },
  ],
  accounts: [
    { accountId: "acc_claude", harness: "claude", label: "Claude · Max · personal", level: "critical", fiveHourPct: 92, weeklyPct: 71, resetsAt: at(48), weeklyResetsAt: "2026-12-10T20:00:00.000Z", agentCount: 3, runOutEstimate: "runs out in about 40 min", observedAt: at(0), stale: false },
    { accountId: "acc_codex", harness: "codex", label: "Codex · Pro", level: "ok", fiveHourPct: 18, weeklyPct: 25, resetsAt: at(240), weeklyResetsAt: "2026-12-11T09:00:00.000Z", agentCount: 2, runOutEstimate: null, observedAt: at(0), stale: false },
  ],
  creditMinor: null, creditLimitMinor: null, agents: [], limits: [], warning: true, observedAt: at(0),
});

describe("M17 fleet on phones (Figma M17.0 3325:219386, M17.2 3326:219827)", () => {
  it("summarises the fleet", () => {
    expect(fleetSubtitle(snapshot)).toBe("3 computers · 2 accounts");
  });

  it("describes each computer and never reads unknown load as 0", () => {
    expect(fleetComputerLine(snapshot.computers[0]!, NOW)).toBe("CPU 31% · RAM 44%");
    expect(fleetComputerLine(snapshot.computers[1]!, NOW)).toBe("CPU 98% · RAM 94% · 3 heavy jobs queued");
    expect(fleetComputerLine(snapshot.computers[2]!, NOW)).toBe("Last seen 12m ago");
    expect(fleetComputerLine({ ...snapshot.computers[0]!, cpuPct: null, ramPct: null }, NOW)).toBe("Load unknown");
    expect(fleetComputerStatus(snapshot.computers.map((c) => c)[1]!)).toEqual({ word: "Saturated", tone: "waiting" });
    expect(fleetComputerStatus(snapshot.computers[2]!)).toEqual({ word: "Offline", tone: "offline" });
  });

  it("shows each usage window with when it resets, and a badge when it runs low", () => {
    const claude = snapshot.accounts[0]!;
    expect(fleetAccountWindow(claude.fiveHourPct, claude.resetsAt, NOW)).toBe("92% · resets 48m");
    expect(fleetAccountWindow(claude.weeklyPct, claude.weeklyResetsAt, NOW)).toBe("71% · resets Thu");
    expect(fleetAccountWindow(null, null, NOW)).toBe("Not reported");
    expect(fleetAccountBadge(claude)).toBe("92% used");
    expect(fleetAccountBadge(snapshot.accounts[1]!)).toBeNull();
    expect(fleetAccountBadge({ ...claude, level: "out" })).toBe("Out of usage");
  });

  it("offers to move the agents on accounts running low", () => {
    expect(fleetMoveCount(snapshot)).toBe(3);
  });

  it("makes the strip on top of Needs you", () => {
    expect(fleetStripChips(snapshot)).toEqual([
      { id: "a:primary", label: "Main 31%", tone: "online" },
      { id: "a:build", label: "build 98% · 3 queued", tone: "attention" },
      { id: "a:kiki", label: "kiki Offline", tone: "offline" },
      { id: "acc_claude", label: "92%", tone: "attention", harness: "claude" },
      { id: "acc_codex", label: "18%", tone: "online", harness: "codex" },
    ]);
  });
});
