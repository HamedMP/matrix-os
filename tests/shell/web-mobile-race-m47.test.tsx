// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebRaceScreen } from "../../shell/src/components/mobile/studio/WebRaceScreen.js";

const computer: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const RACE_ID = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function entry(id: string, harness: string, model: string, state: string, metrics: Record<string, number | null> = {}) {
  return { id, harness, model, state, metrics: { timeMs: null, costUsd: null, testsPassed: null, testsTotal: null, additions: null, deletions: null, ...metrics } };
}
const RACE = {
  id: RACE_ID, task: "Fix flaky reconnect", state: "finished", winnerEntryId: null, revision: 5,
  entries: [
    entry(A, "claude", "Opus 5", "done", { testsPassed: 214, testsTotal: 214, additions: 42, deletions: 7, timeMs: 360_000, costUsd: 0.84 }),
    entry(B, "codex", "GPT-5", "done", { testsPassed: 212, testsTotal: 214, additions: 61, deletions: 12 }),
  ],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderRace(pick: () => Response) {
  const sent: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agents.races.get")) return json({ race: RACE });
    if (url.endsWith("/api/v1/agents.races.pick")) {
      sent.push(JSON.parse(String(init?.body)));
      return pick();
    }
    return json({}, 404);
  });
  const onPicked = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebRaceScreen computer={computer} raceId={RACE_ID} onBack={vi.fn()} onPicked={onPicked} />
    </QueryClientProvider>,
  );
  return { sent, onPicked };
}

describe("Web Mobile Pick a winner (M4.7, Figma 3220:192029)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ranks the runs and picks the one whose tests all passed, against the race's revision", async () => {
    const { sent, onPicked } = renderRace(() => json({ race: { ...RACE, state: "picked", winnerEntryId: A, revision: 6 } }));
    expect(await screen.findByText("2 of 2 runs finished. Ranked by tests, then diff size.")).toBeInTheDocument();
    expect(screen.getByText("2 failing")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pick Run B" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pick Run A" }));
    await waitFor(() => expect(onPicked).toHaveBeenCalled());
    expect(sent[0]).toEqual({ raceId: RACE_ID, pick: { entryId: A, baseRevision: 5, confirmNoTests: false } });
    expect(await screen.findByText("Run A · Claude · Opus 5 won")).toBeInTheDocument();
  });

  it("says to look again when the pick is refused", async () => {
    renderRace(() => json({ error: "conflict" }, 409));
    fireEvent.click(await screen.findByRole("button", { name: "Pick Run A" }));
    expect(await screen.findByText("Couldn't pick it. The race may have changed; look again.")).toBeInTheDocument();
  });
});
