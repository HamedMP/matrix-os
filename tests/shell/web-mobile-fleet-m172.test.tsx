// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebFleetScreen } from "../../shell/src/components/mobile/studio/WebFleetScreen.js";

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const FLEET = {
  computers: [
    { computerId: "a:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: at(0), queuedCount: 0, saturatedSince: null },
    { computerId: "a:build", name: "build-server", state: "saturated", cpuPct: 98, ramPct: 94, lastSeenAt: at(0), queuedCount: 3, saturatedSince: at(-4) },
  ],
  accounts: [
    { accountId: "acc_claude", harness: "claude", label: "Claude · Max · personal", level: "critical", fiveHourPct: 92, weeklyPct: 71, resetsAt: at(48), weeklyResetsAt: null, agentCount: 3, runOutEstimate: null, observedAt: at(0), stale: false },
  ],
  creditMinor: null, creditLimitMinor: null, agents: [], limits: [], warning: true, observedAt: at(0),
};
const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };

function renderFleet(onMove = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebFleetScreen home={home} onBack={() => undefined} onMove={onMove} />
    </QueryClientProvider>,
  );
  return onMove;
}

describe("Web Mobile Fleet (M17.2, Figma 3326:219827)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows computers and accounts from agents.fleet.get, and offers to move the agents on a low account", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(FLEET), { status: 200 }));
    const onMove = renderFleet();
    expect(await screen.findByText("2 computers · 1 account")).toBeInTheDocument();
    const computers = screen.getByRole("list", { name: "Computers" });
    expect(within(computers).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Main computerCPU 31% · RAM 44%Online",
      "build-serverCPU 98% · RAM 94% · 3 heavy jobs queuedSaturated",
    ]);
    const account = screen.getByRole("region", { name: "Claude · Max · personal" });
    expect(account).toHaveTextContent("92% used");
    expect(account).toHaveTextContent("92% · resets 48m");
    fireEvent.click(screen.getByRole("button", { name: "Move 3 agents" }));
    expect(onMove).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://app.matrix-os.com/vm/alice/api/v1/agents.fleet.get");
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("says to update Matrix when the computer has no fleet yet", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 404 }));
    renderFleet();
    expect(await screen.findByText("Update Matrix on Main computer to see your fleet.")).toBeInTheDocument();
  });
});
