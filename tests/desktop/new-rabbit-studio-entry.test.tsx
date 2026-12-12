// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createActions } from "@matrix-os/ui/studio";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { closeStudioTab, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { openChatIndex } from "@desktop/renderer/src/features/mission-control/navigation-roots";
import { registerRabbitsDesktopStudio } from "@desktop/renderer/src/features/rabbits/rabbits-registrations";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { clientFixture } from "./chat-agents-fixture";
import { providerCatalog } from "./canonical-chat-workspace-test-utils";

vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ value: null })),
  onEvent: vi.fn(() => () => undefined),
}));

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  useStudioTabsView.setState(useStudioTabsView.getInitialState(), true);
  vi.unstubAllGlobals();
});

it("reopens a closed retained Chat from New rabbit in Electron Studio without IPC or a setup turn", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const fixture = clientFixture({ matrix: true });
  const fetchFn = vi.fn<typeof fetch>(async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/chat-agents") return Response.json(await fixture.list());
    if (path === "/api/chat-agents/recipe-catalog") return Response.json(await fixture.recipeCatalog());
    if (path === "/api/chat-agents/bot-recipes") return Response.json({ recipes: [] });
    if (path === "/api/chat-providers") return Response.json(providerCatalog);
    if (path === "/api/chat-navigation") return Response.json({ version: 1, truncated: false, items: [] });
    if (path === "/api/chats/masters") return Response.json({ masters: [] });
    if (path === "/api/workspace/projects") return Response.json({ projects: [] });
    if (path === "/api/integrations") return Response.json(await fixture.integrations());
    return Response.json({ error: "Fixture has no response for this route" }, { status: 501 });
  });
  const api = createApiClient({ baseUrl: "https://fixture.invalid", getRuntimeSlot: () => "primary", fetchFn });
  useConnection.setState({ status: "signed-in", userId: "owner_studio_fixture", api, runtimeSlot: "primary", authGeneration: 7 });
  const unregister = registerRabbitsDesktopStudio({ openTab: vi.fn(), openSettings: vi.fn() });
  try {
    const tabId = openChatIndex();
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(await screen.findByRole("tabpanel")).toBeTruthy();
    const action = createActions.get("rabbits.new")!;
    expect(action.flag).toBe("studio_v2_rabbits");
    act(() => {
      closeStudioTab(tabId);
      expect(useStudioTabsView.getState().hidden).toContain(tabId);
      action.run();
    });
    expect(useStudioTabsView.getState().hidden).not.toContain(tabId);
    expect(useTabs.getState().activeTabId).toBe(tabId);
    const start = await screen.findByRole<HTMLButtonElement>("button", { name: "Start from scratch" });
    expect(start.disabled).toBe(false);
    expect(fetchFn.mock.calls.filter(([url, init]) => init?.method === "POST" && new URL(String(url)).pathname.startsWith("/api/chats"))).toEqual([]);
    expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "app:open-chat-complete")).toEqual([]);
  } finally { unregister(); }
});
