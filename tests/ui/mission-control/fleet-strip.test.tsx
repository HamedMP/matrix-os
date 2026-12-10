// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FleetSnapshot } from "../../../packages/contracts/src/agents-orchestration/mission/fleet.js";
import { FleetStrip } from "../../../packages/ui/src/mission-control/FleetStrip.js";

afterEach(cleanup);

const fleet = (queuedCount: number): FleetSnapshot => ({
  computers: [{ computerId: "main", name: "Main computer", state: "saturated", cpuPct: 100, ramPct: 76, lastSeenAt: null, queuedCount, saturatedSince: null }],
  accounts: [], agents: [], limits: [], creditMinor: null, creditLimitMinor: null, observedAt: "2026-12-09T10:00:00.000Z",
} as unknown as FleetSnapshot);

describe("85.10 fleet strip · a saturated computer says so in words, not only colour", () => {
  it("shows At capacity when nothing is queued, and the queue count when jobs wait", () => {
    const { rerender } = render(<FleetStrip fleet={fleet(0)} onOpen={vi.fn()} />);
    const chip = screen.getByLabelText("Main computer saturated");
    expect(within(chip).getByText("At capacity")).toBeTruthy();
    rerender(<FleetStrip fleet={fleet(3)} onOpen={vi.fn()} />);
    expect(within(screen.getByLabelText("Main computer saturated")).getByText("3 queued")).toBeTruthy();
    expect(screen.queryByText("At capacity")).toBeNull();
  });
});
