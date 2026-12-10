// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebBrowserRuns } from "../../shell/src/components/mobile/studio/WebBrowserRuns.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const RUN = {
  runId: "run_1", computerId: "a:primary", computerName: "Main computer", actor: { kind: "agent", harness: "codex" }, actorLabel: "codex", windowId: "w_1",
  state: "waiting_approval", phase: "paused", title: "Book the cheapest fare", url: "https://united.com/checkout", lastStep: "Filled passenger details", stepCount: 14,
  queue: null, reason: null, result: null, revision: 3, startedAt: "2026-12-09T12:00:00.000Z", endedAt: null,
  approval: { approvalId: "ba_1", riskClass: "purchase", title: "codex wants to buy a ticket", why: "Cheapest refundable fare", origin: "united.com", amountMinor: 41_230, currency: "USD", expiresAt: "2026-12-09T12:10:00.000Z", page: "Checkout", fields: [{ label: "Card", value: null }] },
};
const STEPS = { steps: [{ runId: "run_1", seq: 1, verb: "Opened", targetLabel: "united.com", state: "done", riskClass: null, decisionRef: null, thumbRef: null, durationMs: 400, at: "2026-12-09T12:00:01.000Z" }], nextCursor: null };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderRuns() {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/browser.runs.list")) return json({ runs: [RUN], nextCursor: null });
    if (url.endsWith("/browser.runs.get")) return json(RUN);
    if (url.endsWith("/browser.runs.steps")) return json(STEPS);
    if (url.endsWith("/browser.runs.decide")) return json({ ...RUN, state: "browsing", approval: null, revision: 4 });
    if (url.endsWith("/browser.runs.takeControl")) return json({ ...RUN, state: "owner_control", approval: null, revision: 4 });
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebBrowserRuns home={home} onBack={() => undefined} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const bodyOf = (fetchMock: ReturnType<typeof renderRuns>, suffix: string) => JSON.parse(String(fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix))?.[1]?.body));

describe("Web Mobile browser runs (M16.1 3287:213395, M16.2 3288:213497, M16.3 3287:213493)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists runs and opens one with its risky step, steps and controls", async () => {
    renderRuns();
    fireEvent.click(await screen.findByRole("button", { name: /^Book the cheapest fare/ }));
    expect(await screen.findByRole("heading", { name: "Book the cheapest fare" })).toBeInTheDocument();
    expect(screen.getByText("codex · Main computer · 14 steps")).toBeInTheDocument();
    const step = screen.getByRole("region", { name: "codex wants to buy a ticket" });
    expect(step).toHaveTextContent("Checkout · united.com");
    expect(step).toHaveTextContent("$412.30");
    expect(step).toHaveTextContent("Card: hidden");
    expect(within(step).getAllByRole("button").map((b) => b.textContent)).toEqual(["Allow once", "Not now", "Stop the run"]);
    expect(await screen.findByText("Opened united.com")).toBeInTheDocument();
  });

  it("decides the risky step and takes control with the run's revision", async () => {
    const fetchMock = renderRuns();
    fireEvent.click(await screen.findByRole("button", { name: /^Book the cheapest fare/ }));
    const step = await screen.findByRole("region", { name: "codex wants to buy a ticket" });
    fireEvent.click(within(step).getByRole("button", { name: "Allow once" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/browser.runs.decide"))).toBe(true));
    expect(bodyOf(fetchMock, "/browser.runs.decide")).toEqual({ runId: "run_1", approvalId: "ba_1", decision: "allow_once", via: "studio" });
    // The decision returns the run at revision 4; Take control sends that latest revision.
    await vi.waitFor(() => expect(screen.queryByRole("region", { name: "codex wants to buy a ticket" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/browser.runs.takeControl"))).toBe(true));
    expect(bodyOf(fetchMock, "/browser.runs.takeControl")).toEqual({ runId: "run_1", baseRevision: 4 });
  });
});
