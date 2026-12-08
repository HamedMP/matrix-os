// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryReports } from "@matrix-os/contracts/ai-usage";

const { invoke, onEvent, get, identity } = vi.hoisted(() => ({
  onEvent: vi.fn(),
  invoke: vi.fn<(channel: string, payload: unknown) => Promise<unknown>>(),
  identity: { owner: "user_a" as string | null, authGeneration: 3 },
  get: vi.fn<(path: string) => Promise<unknown>>(),
}));
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke, onEvent }));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => {
  const api = { forRuntime: () => api, get };
  const state = { api, userId: "user_a", runtimeSlot: "studio", authGeneration: 3 };
  return { useConnection: (select: (value: typeof state) => unknown) => select({
    ...state, api: identity.owner ? api : null, userId: identity.owner, authGeneration: identity.authGeneration,
  }) };
});
vi.mock("../../desktop/src/renderer/src/stores/runtime-computers", () => {
  const state = { computers: [{ runtimeSlot: "studio", label: "Studio" }], refresh: async () => undefined };
  return { useRuntimeComputers: (select: (value: typeof state) => unknown) => select(state) };
});

const now = new Date();
const synced = { status: "synced", syncedAt: now.toISOString() } as const;

function indexedUsage(hasMacRun: boolean) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const reports = createHistoryReports(now.toISOString(), timeZone, now);
  if (hasMacRun) reports.push({
    id: "mac-run", session: "mac", agent: "codex", model: "gpt-5.5", timestamp: now.toISOString(),
    input: 24_000, cachedInput: 0, cacheWrite: 0, output: 1_000,
  });
  return { version: 1, events: [], issues: 0, history: {
    timeZone, reports: reports.finish(),
    coverage: { machines: [], files: 1, bytes: 1, indexedBytes: 1, oldest: null, newest: null, issues: 0, failedRoots: 0, indexedAt: now.toISOString() },
  } };
}

beforeAll(() => { Element.prototype.scrollIntoView = vi.fn(); });

beforeEach(() => {
  onEvent.mockReset().mockReturnValue(() => undefined);
  identity.owner = "user_a";
  identity.authGeneration = 3;
  invoke.mockReset().mockResolvedValue(synced);
  const live = indexedUsage(false);
  const backup = { version: 1, ownerId: "user_a", report: indexedUsage(true) };
  get.mockReset().mockImplementation(async (path) => path.startsWith("/api/ai-usage") ? live : backup);
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("Electron Studio AI usage", () => {
  it("shows the shared cache-write total from a Claude history report", async () => {
    const live = indexedUsage(false);
    const reports = createHistoryReports(now.toISOString(), live.history.timeZone, now);
    reports.push({
      id: "claude-run", session: "claude", agent: "claude", model: "claude-opus-5", timestamp: now.toISOString(),
      input: 2_000, cachedInput: 3_000, cacheWrite: 4_000, output: 1_000,
    });
    get.mockImplementation(async (path) => path.startsWith("/api/ai-usage")
      ? { ...live, history: { ...live.history, reports: reports.finish() } }
      : { version: 1, ownerId: "user_a", report: indexedUsage(false) });
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);
    expect((await screen.findByText("Cache writes")).nextElementSibling?.textContent).toBe("4,000");
    expect(screen.getByText("Processed tokens").nextElementSibling?.textContent).toBe("10,000");
  });

  it("clears the previous owner's usage across sign-out and sign-in", async () => {
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    const { rerender } = render(<AiUsageStudioPage />);
    expect(await screen.findByText("gpt-5.5")).toBeTruthy();

    identity.owner = null;
    rerender(<AiUsageStudioPage />);
    expect(screen.queryByText("gpt-5.5")).toBeNull();

    get.mockRejectedValue(new Error("Usage unavailable"));
    identity.owner = "user_b";
    identity.authGeneration += 1;
    rerender(<AiUsageStudioPage />);
    expect((await screen.findByRole("alert")).textContent).toContain("Usage is unavailable");
    expect(screen.queryByText("gpt-5.5")).toBeNull();
  });

  it("shows computer usage during a pending Mac sync and rereads the synced export", async () => {
    const transfer = Promise.withResolvers<typeof synced>();
    invoke.mockReturnValueOnce(transfer.promise);
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);

    expect(invoke).toHaveBeenCalledWith("runtime:ai-usage-sync", { runtimeSlot: "studio", authGeneration: 3, force: false });
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(screen.getByText("Syncing usage from this Mac…")).toBeTruthy();

    transfer.resolve(synced);
    expect(await screen.findByText("Codex")).toBeTruthy();
    expect(screen.getByText("Usage synced from this Mac.")).toBeTruthy();
  });

  it("opens a partial local scan on an unpaired Mac and can return to Matrix history", async () => {
    invoke.mockImplementation(async (channel) => {
      if (channel === "runtime:ai-usage-sync") return { status: "unpaired" };
      return { version: 1, issues: 0, events: [{
        id: "local-run", session: "mac", agent: "claude", model: "claude-opus-5", timestamp: now.toISOString(),
        input: 24_000, cachedInput: 0, cacheWrite: 0, output: 1_000,
      }] };
    });
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(screen.getByText("Mac usage sync is not set up.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("runtime:ai-usage", expect.anything());

    const source = screen.getByRole("combobox", { name: "Usage source" });
    fireEvent.keyDown(source, { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Recent local scan (partial)" }), { key: "Enter" });
    expect(await screen.findByText("claude-opus-5")).toBeTruthy();
    expect(source.textContent).toContain("Recent local scan (partial)");
    expect(invoke).toHaveBeenCalledWith("runtime:ai-usage", { runtimeSlot: "studio", authGeneration: 3 });

    fireEvent.keyDown(source, { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: /Matrix history/ }), { key: "Enter" });
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(screen.queryByText("claude-opus-5")).toBeNull();
  });

  it("reloads Matrix history and clears a failed status when background sync succeeds", async () => {
    invoke.mockRejectedValueOnce(new Error("Transfer failed"));
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(await screen.findByText("Mac usage sync failed. It will retry automatically.")).toBeTruthy();

    const listener = onEvent.mock.calls.find(([event]) => event === "runtime:ai-usage-synced")?.[1];
    expect(listener).toBeTypeOf("function");
    const completion = { ownerId: "user_a", runtimeSlot: "studio", authGeneration: 3, syncedAt: synced.syncedAt };
    await act(async () => listener({ ...completion, authGeneration: 2 }));
    expect(screen.getByText("Mac usage sync failed. It will retry automatically.")).toBeTruthy();
    expect(screen.queryByText("gpt-5.5")).toBeNull();

    await act(async () => listener(completion));
    expect(await screen.findByText("gpt-5.5")).toBeTruthy();
    expect(screen.getByText("Usage synced from this Mac.")).toBeTruthy();
    expect(screen.queryByText("Mac usage sync failed. It will retry automatically.")).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("keeps computer usage on a failed sync and forces a retry on Refresh", async () => {
    invoke.mockRejectedValueOnce(new Error("Transfer failed"));
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);

    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(await screen.findByText("Mac usage sync failed. It will retry automatically.")).toBeTruthy();
    const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh usage" });
    await waitFor(() => expect(refresh.disabled).toBe(false));
    fireEvent.click(refresh);
    expect(invoke).toHaveBeenLastCalledWith("runtime:ai-usage-sync", { runtimeSlot: "studio", authGeneration: 3, force: true });
    expect(await screen.findByText("Codex")).toBeTruthy();
  });
});
