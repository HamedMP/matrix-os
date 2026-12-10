// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebCapacityCards } from "../../shell/src/components/mobile/studio/WebCapacityCards.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const GB = 1024 ** 3;
const CAPACITY = {
  reclaim: [{ id: "rp_1", computerId: "a:mac", computerName: "This Mac", pressure: "critical", signal: "", items: [
    { id: "ri_1", kind: "orphaned_dev_server", label: "vite dev server", bytes: 2 * GB, undo: "restart" },
    { id: "ri_2", kind: "stale_build_cache", label: ".next cache", bytes: GB, undo: "rebuilds" },
  ], neverTouched: [], state: "proposed", revision: 7 }],
  jobComputers: [], pausedComputerIds: [],
  plan: { goalId: "goal_1", goalLabel: "Studio v2", suggestion: { jobLabel: "ws9-race", title: "ws9-race needs 7.5 GB", budgetLeftMinor: 1_970, budgetMinor: 2_000, options: [
    { id: "opt_job", kind: "job_computer", title: "16 GB job computer", detail: "16 GB job computer · ~$0.30 · 90d archive.", recommended: true },
  ] } },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderCards() {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/agents.capacity.get")) return json(CAPACITY);
    if (url.endsWith("/agents.capacity.reclaim")) return json({ ...CAPACITY.reclaim[0], state: "approved" });
    if (url.endsWith("/agents.capacity.quoteJobComputer")) return json({ quoteId: "q_1", goalId: "goal_1", jobLabel: "ws9-race", estimateMinor: 30, expiresAt: "2026-12-09T13:00:00.000Z" });
    if (url.endsWith("/agents.capacity.createJobComputer")) return json({ id: "jc_1" });
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebCapacityCards home={home} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const bodyOf = (fetchMock: ReturnType<typeof renderCards>, suffix: string) => JSON.parse(String(fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix))?.[1]?.body));

describe("Web Mobile reclaim and job-computer cards (M17.9, Figma 3372:297789)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("reclaims every idle item in one tap", async () => {
    const fetchMock = renderCards();
    const card = await screen.findByRole("region", { name: "Memory pressure · This Mac" });
    expect(card).toHaveTextContent("Reclaim 3 GB (2 idle items) · active work untouched.");
    fireEvent.click(within(card).getByRole("button", { name: "Reclaim 3 GB" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agents.capacity.reclaim"))).toBe(true));
    expect(bodyOf(fetchMock, "/agents.capacity.reclaim")).toEqual({ proposalId: "rp_1", itemIds: ["ri_1", "ri_2"], baseRevision: 7 });
  });

  it("Choose reclaims only the picked items", async () => {
    const fetchMock = renderCards();
    const card = await screen.findByRole("region", { name: "Memory pressure · This Mac" });
    fireEvent.click(within(card).getByRole("button", { name: "Choose" }));
    fireEvent.click(within(card).getByRole("checkbox", { name: /^\.next cache/ }));
    fireEvent.click(within(card).getByRole("button", { name: "Reclaim 1 selected" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agents.capacity.reclaim"))).toBe(true));
    expect(bodyOf(fetchMock, "/agents.capacity.reclaim").itemIds).toEqual(["ri_2"]);
  });

  it("approves the job computer through a quote, and Wait hides the card", async () => {
    const fetchMock = renderCards();
    const card = await screen.findByRole("region", { name: "ws9-race needs 7.5 GB" });
    expect(card).toHaveTextContent("16 GB job computer · ~$0.30 · 90d archive.");
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agents.capacity.createJobComputer"))).toBe(true));
    expect(bodyOf(fetchMock, "/agents.capacity.quoteJobComputer")).toEqual({ goalId: "goal_1", jobLabel: "ws9-race" });
    expect(bodyOf(fetchMock, "/agents.capacity.createJobComputer")).toMatchObject({ quoteId: "q_1" });
    cleanup();
    renderCards();
    fireEvent.click(within(await screen.findByRole("region", { name: "ws9-race needs 7.5 GB" })).getByRole("button", { name: "Wait" }));
    expect(screen.queryByRole("region", { name: "ws9-race needs 7.5 GB" })).toBeNull();
  });
});
