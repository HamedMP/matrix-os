// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createHistoryReports } from "@matrix-os/contracts/ai-usage";
import { AiUsageStudioPage } from "../../shell/src/components/settings/sections/AiUsageStudioPage";

const identity = vi.hoisted(() => ({ owner: "owner_a" }));
vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ isLoaded: true, user: { id: identity.owner } }),
}));
vi.mock("../../shell/src/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => false }));

afterEach(() => {
  cleanup();
  identity.owner = "owner_a";
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["owner", "gateway"] as const)("isolates loaded and stale usage when the %s changes", async (boundary) => {
  const now = new Date();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const reports = createHistoryReports(now.toISOString(), timeZone, now);
  reports.push({
    id: "run", session: "session", agent: "codex", model: "gpt-5.5", timestamp: now.toISOString(),
    input: 24_000, cachedInput: 0, cacheWrite: 0, output: 1_000,
  });
  const reply = Promise.withResolvers<Response>();
  const fetchUsage = vi.fn().mockResolvedValueOnce(Response.json({
    version: 1, events: [], issues: 0, history: {
      timeZone, reports: reports.finish(), coverage: {
        machines: [], files: 1, bytes: 1, indexedBytes: 1, oldest: null, newest: null,
        issues: 0, failedRoots: 0, indexedAt: now.toISOString(),
      },
    },
  })).mockReturnValueOnce(reply.promise);
  vi.stubGlobal("fetch", fetchUsage);
  vi.stubGlobal("React", React);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  const { rerender } = render(<AiUsageStudioPage />);
  expect(await screen.findByText("gpt-5.5")).toBeTruthy();

  if (boundary === "owner") identity.owner = "owner_b";
  else window.history.replaceState(null, "", "/vm/other-computer");
  rerender(<AiUsageStudioPage />);
  expect(screen.queryByText("gpt-5.5")).toBeNull();

  reply.resolve(new Response(null, { status: 503 }));
  expect((await screen.findByRole("alert")).textContent).toContain("Usage is unavailable");
  expect(screen.queryByText("gpt-5.5")).toBeNull();
});
