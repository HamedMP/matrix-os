// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes(fleet: () => Response) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/v1/agents.fleet.get")) return fleet();
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderInbox() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

describe("Web Mobile fleet strip on Needs you (M17.0 3325:219386, M17.1 3326:219483)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows each computer and account as a chip, and opens Fleet from the strip", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json(FLEET)));
    renderInbox();
    const strip = await screen.findByRole("button", { name: /^Fleet:/ });
    expect(within(strip).getAllByTestId(/^fleet-chip-/).map((chip) => chip.textContent)).toEqual(["Main 31%", "build 98% · 3 queued", "92%"]);
    fireEvent.click(strip);
    expect(await screen.findByRole("heading", { name: "Fleet" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeInTheDocument();
  });

  it("shows no strip on a computer without mission control", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({}, 404)));
    renderInbox();
    await screen.findByRole("heading", { name: "Inbox" });
    expect(screen.queryByRole("button", { name: /^Fleet:/ })).toBeNull();
  });
});
