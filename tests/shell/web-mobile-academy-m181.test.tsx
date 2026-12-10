// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebAcademyHome } from "../../shell/src/components/mobile/studio/WebAcademyHome.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const HOME = {
  today: { lessonId: "set-boundaries", trackId: "agentic-coding", title: "Set agent boundaries", minutes: 8, position: "2 of 6", why: "", project: "matrix-os" },
  stats: { lessonsDone: 9, lessonsThisWeek: 5, findingsFixed: 2, findingsTotal: 7, hoursBackPerWeek: null },
  streak: { current: 12, best: 20, freezes: 1, week: ["done", "done", "done", "done", "done", "today", "future"] },
  picks: [{ id: "pick_1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "medium", trackId: "agentic-coding", lessonId: "fix-flakes", minutes: 10 }],
  tracks: [{ id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "", roles: [], lessonCount: 6, lessonsDone: 2, estimate: "1 h", meta: null, tag: null }],
  trackTotal: 1, skillCounts: {}, sessionCount: 1, tutor: null, hasData: true, placement: null, advent: null, refreshFailed: false,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderAcademy(response: () => Response = () => json(HOME)) {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/academy.home")) return response();
    if (url.endsWith("/academy.picks.dismiss")) return json({});
    if (url.endsWith("/academy.lessons.start")) return json({ run: { id: "run_1" } });
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebAcademyHome home={home} onBack={() => undefined} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

describe("Web Mobile Academy today (M18.1, Figma 3361:228918)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the streak, today's lesson, the week, picks and tracks, and starts the lesson", async () => {
    const fetchMock = renderAcademy();
    expect(await screen.findByText("12-day streak · 5 lessons this week")).toBeInTheDocument();
    const today = screen.getByRole("region", { name: "Set agent boundaries" });
    expect(today).toHaveTextContent("Today · 8 min");
    expect(today).toHaveTextContent("Throwaway worktree on matrix-os.");
    expect(within(screen.getByRole("list", { name: "This week" })).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByRole("region", { name: "Repeated pnpm test failures" })).toHaveTextContent("Medium");
    expect(screen.getByRole("listitem", { name: "Agentic coding" })).toHaveTextContent("2 of 6");
    fireEvent.click(within(today).getByRole("button", { name: "Start lesson" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/academy.lessons.start"))).toBe(true));
    const start = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/academy.lessons.start"));
    expect(JSON.parse(String(start?.[1]?.body))).toEqual({ lessonId: "set-boundaries", computerId: "alice:primary", project: "matrix-os" });
  });

  it("says to update Matrix when the computer has no Academy", async () => {
    renderAcademy(() => json({}, 404));
    expect(await screen.findByText("Update Matrix on Main computer to use Academy.")).toBeInTheDocument();
  });
});
