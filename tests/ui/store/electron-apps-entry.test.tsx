// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { studioHost } from "@matrix-os/ui/studio";
import type { StoreHome } from "@matrix-os/contracts/store";
import { afterEach, expect, it, vi } from "vitest";

// Registered Studio surfaces check their own flag through the desktop flag source (PostHog in the app).
// The Store's launcher entry is gated separately by /api/store/flags, which each test answers itself.
vi.mock("../../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => ({ subscribe: (_key: string, listener: (value: boolean) => void) => { listener(true); return () => undefined; } }),
}));
import { TabPane } from "../../../desktop/src/renderer/src/features/mission-control/TabContent";
import { registerStoreStudio } from "../../../desktop/src/renderer/src/features/store/store-studio-registrations";
import { bindDesktopStudioHost } from "../../../desktop/src/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { useTabs } from "../../../desktop/src/renderer/src/stores/tabs";
import { clearDesktopApps } from "../../desktop/apps-query-test-utils";

const home = {
  featured: null,
  forYouCandidates: [],
  sections: {
    topApps: { status: "ok", items: [] },
    newThisWeek: { status: "ok", items: [] },
    madeByMatrix: { status: "ok", items: [] },
  },
  asOf: "2026-12-08T00:00:00.000Z",
  stale: false,
} satisfies StoreHome;

function openApps(storeEnabled: boolean) {
  const fetchFn = vi.fn(async (url: string) => {
    switch (new URL(url).pathname) {
      case "/api/store/flags": return Response.json({ enabled: storeEnabled });
      case "/api/store/catalog/home": return Response.json(home);
      case "/api/store/orgs": return Response.json({ items: [] });
      case "/api/integrations": return Response.json([]);
      case "/api/apps": return Response.json([{ slug: "app-gallery", name: "App Gallery" }, { slug: "notes", name: "Notes" }]);
      default: return Response.json({}, { status: 404 });
    }
  });
  const api = createApiClient({ baseUrl: "https://computer.test", getRuntimeSlot: () => "primary", fetchFn });
  useConnection.setState({
    api, platformHost: "https://computer.test", runtimeSlot: "primary",
    status: "signed-in", userId: null, organizationId: null, organizationStatus: "none",
  });
  useTabs.setState({ tabs: [], activeTabId: null });
  useTabs.getState().openTab({ kind: "apps", title: "Apps" });
  return fetchFn;
}

function Workspace() {
  const activeTab = useTabs(state => state.tabs.find(tab => tab.id === state.activeTabId));
  // The legacy app tab uses a native WebContentsView. Verify its tab route in jsdom.
  return activeTab?.kind === "apps" || activeTab?.kind === "studio" ? <TabPane tab={activeTab} active /> : null;
}

afterEach(() => {
  cleanup();
  clearDesktopApps();
  useConnection.setState({ api: null });
  useTabs.setState({ tabs: [], activeTabId: null });
  useDesktopStudioGate.setState({ shell: null });
});

it("opens the registered Matrix Store Home from Electron's hosted Apps tab", async () => {
  registerStoreStudio(studioHost.host);
  const unbind = bindDesktopStudioHost();
  // Studio tab surfaces render only with the shell gate on (DesktopStudioFlagsBridge sets it in the app).
  useDesktopStudioGate.setState({ shell: true });
  try {
    const fetchFn = openApps(true);
    render(<Workspace />);
    await screen.findByRole("button", { name: "Notes" });
    // Copy pass P1: one name for one thing. The legacy App Gallery tile hides while the Store is on.
    expect(screen.queryByRole("button", { name: "App Gallery" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Matrix Store" }));
    expect(await screen.findByRole("heading", { name: "Categories" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Matrix Store" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discover" }).getAttribute("aria-current")).toBe("page");
    expect(fetchFn).toHaveBeenCalledWith("https://computer.test/api/store/catalog/home", expect.anything());
  } finally {
    unbind();
  }
});

it("keeps the existing app route and hides Matrix Store when the Store flag is off", async () => {
  const fetchFn = openApps(false);
  await act(async () => { render(<Workspace />); });
  const existing = await screen.findByRole("button", { name: "App Gallery" });
  expect(fetchFn).toHaveBeenCalledWith("https://computer.test/api/store/flags", expect.anything());
  expect(screen.queryByRole("button", { name: "Matrix Store" })).toBeNull();
  fireEvent.click(existing);
  const { activeTabId, tabs } = useTabs.getState();
  expect(tabs.find(tab => tab.id === activeTabId)).toMatchObject({ kind: "app", slug: "app-gallery" });
});
