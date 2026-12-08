// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FleetView as FleetViewData } from "../../../packages/contracts/src/index.js";
import { fleetCards, fleetConnection, lastSeenLabel, OFFLINE_AFTER_MS, RECONNECTING_AFTER_MS } from "../../../packages/ui/src/fleet/fleet-view-model.js";
import { FleetView } from "../../../packages/ui/src/fleet/FleetView.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

const empty: FleetViewData = { summary: { computers: 0, healthy: 0, offline: 0, waiting: 0, failed: 0, version: null, needsYou: 0 }, rows: [], observedAt: new Date().toISOString() };

describe("fleet view model (23.5)", () => {
  it("never claims health over an empty fleet", () => {
    const cards = fleetCards(empty);
    expect(cards[0]).toMatchObject({ value: "0", detail: "No computers yet" });
    expect(cards.map((card) => card.detail).join(" ")).not.toMatch(/healthy/);
    expect(fleetCards({ ...empty, summary: { ...empty.summary, waiting: 3 } })[0]!.detail).toBe("3 waiting to be created");
  });

  it("waits 800 ms before Reconnecting and 5 s before Offline", () => {
    const start = 1_000_000;
    expect(fleetConnection(start - 1, start, start + RECONNECTING_AFTER_MS - 1)).toBe("live");
    expect(fleetConnection(start - 1, start, start + RECONNECTING_AFTER_MS)).toBe("reconnecting");
    expect(fleetConnection(start - 1, start, start + OFFLINE_AFTER_MS)).toBe("offline");
    expect(fleetConnection(start, null, start + 60_000)).toBe("live");
  });

  it("labels last seen compactly and dashes the unknown", () => {
    const now = Date.parse("2026-12-08T06:00:00.000Z");
    expect([lastSeenLabel(null, now), lastSeenLabel("2026-12-08T05:59:40.000Z", now), lastSeenLabel("2026-12-08T03:00:00.000Z", now)]).toEqual(["—", "now", "3h"]);
  });
});

describe("fleet view", () => {
  it("shows the empty state with Provision for a fleet with no computers, and dashes CPU", async () => {
    const client = createTeamClient(async () => ({ status: 200, body: { ...empty, rows: [{ key: "b:0", computer: null, person: "Rosa Martin", status: "waiting", version: null, cpuPercent: null, aiThisMonthUsd: null, lastSeenAt: null }], summary: { ...empty.summary, waiting: 1 } } }));
    render(<FleetView client={client} organizationId="org_2acme0000000000000000001" organizationName="Acme Studio" fdeBadge="As FDE · finna.ai" />);
    expect(await screen.findByText("Waiting to be created")).toBeTruthy();
    expect(screen.getByText("1 waiting to be created")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });
});
