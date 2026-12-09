// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Codex P1 on stack 1. User outcome: on Electron Desktop the Studio AI usage
// page still includes the runs made on this Mac, as today's page does, by
// syncing the Mac's usage into the computer before reading it. Faults caught:
// the Studio page reading only the computer and silently dropping Mac usage.
const invoke = vi.fn(async (channel: string) => (channel === "runtime:ai-usage-sync" ? { status: "synced" } : {}));
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke: (channel: string, payload: unknown) => invoke(channel, payload) }));
const loadDesktopUsage = vi.fn(async (input: { sync(): Promise<unknown> }) => {
  await input.sync();
  return { snapshot: { version: 1, events: [], issues: 0 }, backup: true, sync: "synced" };
});
vi.mock("../../desktop/src/renderer/src/lib/ai-usage-history", () => ({ loadDesktopUsage: (input: never) => loadDesktopUsage(input) }));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => {
  const api = { forRuntime: () => api, get: vi.fn() };
  const state = { api, userId: "user_a", runtimeSlot: "studio", authGeneration: 3 };
  return { useConnection: (select: (value: typeof state) => unknown) => select(state) };
});
vi.mock("../../desktop/src/renderer/src/stores/runtime-computers", () => {
  const state = { computers: [{ runtimeSlot: "studio", label: "Studio" }], refresh: async () => undefined };
  return { useRuntimeComputers: (select: (value: typeof state) => unknown) => select(state) };
});
vi.mock("../../desktop/src/renderer/src/features/settings/budgets-client", () => ({ createDesktopBudgetsClient: () => null }));

afterEach(cleanup);

describe("Electron Studio AI usage", () => {
  it("syncs this Mac's usage into the selected computer before reading it", async () => {
    const { default: AiUsageStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage");
    render(<AiUsageStudioPage />);
    expect(await screen.findByText("No AI usage yet")).toBeTruthy();
    expect(loadDesktopUsage).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("runtime:ai-usage-sync", { runtimeSlot: "studio", authGeneration: 3, force: false });
  });
});
