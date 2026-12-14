// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_STUDIO_LAYOUT_PREFS, type StudioShellPrefsV1 } from "@matrix-os/contracts/studio";
import { GetStartedAnswersProvider, GettingStartedVisibilityProvider } from "@matrix-os/ui";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { PostHogFlagClient } from "@matrix-os/ui/feature-flags";
import MissionControl from "@desktop/renderer/src/features/mission-control/MissionControl";
import { markDesktopFeatureFlagsReady } from "@desktop/renderer/src/features/support/desktop-feature-flags";
import { DesktopStudioFlagsBridge, useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { createApiClient } from "@desktop/renderer/src/lib/api";

vi.hoisted(() => {
  vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "fixture");
  vi.stubEnv("VITE_MATRIX_FLAGS", "");
});

// Render the real views, menus, flags and preferences. Stub only the tab's app content and unrelated network events.
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab }: { tab: { title: string } }) => <div>{tab.title} content</div>,
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@desktop/renderer/src/stores/terminal-agent-events", async (actual) => ({
  ...await actual<object>(), wireTerminalAgentEvents: () => () => undefined,
}));

const layout = { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarWidth: 387, paneSplit: 0.62, sidebarCollapsed: true };
const remembered: StudioShellPrefsV1 = { version: 1, active: true, lastNonStudioView: "desktop", layout };
let flags: Record<string, boolean> | null;
const callbacks = new Set<Parameters<PostHogFlagClient["onFeatureFlags"]>[0]>();
const posthog: PostHogFlagClient = {
  onFeatureFlags(callback) {
    callbacks.add(callback);
    if (flags) callback(Object.keys(flags), flags);
    return () => { callbacks.delete(callback); };
  },
  isFeatureEnabled: (key) => flags?.[key],
};

function publish(program: boolean, shell: boolean) {
  flags = { studio_v2: program, studio_v2_shell: shell };
  for (const callback of callbacks) callback(Object.keys(flags), flags);
}

const beforeConnection = useConnection.getInitialState();

beforeEach(() => {
  flags = null;
  markDesktopFeatureFlagsReady(posthog);
  useDesktopStudioGate.setState({ shell: null });
  useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
  useStudioShell.setState(useStudioShell.getInitialState(), true);
  useUi.setState(useUi.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  useConnection.setState({ status: "signed-in", userId: "fixture-owner", handle: "fixture", authGeneration: 7, api: null });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});

afterEach(() => {
  cleanup();
  markDesktopFeatureFlagsReady(null);
  useConnection.setState(beforeConnection, true);
  callbacks.clear();
  vi.unstubAllGlobals();
});

function mount(prefs: { studio: unknown; ordinary: unknown }, chromeStatus?: React.ReactNode) {
  const writes = vi.fn<(payload: unknown) => void>();
  window.operator = {
    async invoke(channel, payload) {
      if (channel === "state:get") {
        const key = (payload as { key: string }).key;
        return { value: await (key === "studioShell" ? prefs.studio : key === "desktopShell" ? prefs.ordinary : null) };
      }
      if (channel === "state:set") writes(payload);
      if (channel === "local-terminal:watch") return { status: "ready", terminals: [] };
      return { ok: true };
    },
    on: () => () => undefined,
  };
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { writes, ...render(<QueryClientProvider client={query}>
    <GettingStartedVisibilityProvider scope="fixture"><GetStartedAnswersProvider scope="fixture"><Tooltip.Provider>
      <DesktopStudioFlagsBridge /><MissionControl chromeStatus={chromeStatus} />
    </Tooltip.Provider></GetStartedAnswersProvider></GettingStartedVisibilityProvider>
  </QueryClientProvider>) };
}

function shortcut(modifiers = {}) {
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true, ...modifiers });
}

async function openViewMenu() {
  fireEvent.pointerDown(screen.getByRole("tab", { name: "Desktop", exact: true }), { button: 0, ctrlKey: false });
  return screen.findByRole("menu");
}

it.each([
  { previous: remembered, mode: "canvas", testId: "native-desktop-canvas" },
  { previous: remembered, mode: "desktop", testId: "native-desktop-workspace" },
  { previous: null, mode: null, testId: "native-desktop-workspace" },
])("starts the ordinary $mode view after reading Electron state with both flags enabled", async ({ previous, mode, testId }) => {
  publish(true, true);
  const { writes } = mount({ studio: previous, ordinary: mode ? { mode } : null });

  await waitFor(() => expect(useStudioShell.getState().hydrated).toBe(true));
  expect(screen.queryByTestId("studio-root")).toBeNull();
  expect(await screen.findByTestId(testId)).toBeVisible();
  if (previous) expect(useStudioShell.getState().layout).toEqual(layout);
  expect(writes).not.toHaveBeenCalled();
});

it.each(["desktop", "canvas"])("keeps build status and ordinary %s controls in one titlebar", async (mode) => {
  publish(true, true);
  mount({ studio: remembered, ordinary: { mode } }, <div role="status">Dev build</div>);
  const chrome = screen.getByRole("banner");
  expect(await screen.findByText("Dev build")).toBeTruthy();
  expect(chrome).toContainElement(screen.getByText("Dev build"));
  const content = await screen.findByTestId(mode === "canvas" ? "native-desktop-canvas" : "native-desktop-workspace");
  expect(chrome.nextElementSibling).toContainElement(content);
});

it("enters with the actual View picker, keeps the tab and layout, and starts Canvas on the next launch", async () => {
  publish(true, true);
  const { writes, unmount } = mount({ studio: { ...remembered, active: false }, ordinary: { mode: "canvas" } });
  await screen.findByTestId("native-desktop-canvas");
  let tabId: string;
  act(() => { tabId = useTabs.getState().openTab({ kind: "notes", title: "Retained notes" }); });
  await openViewMenu();
  expect(screen.queryByTestId("studio-root")).toBeNull();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Studio view" }));

  expect(await screen.findByTestId("studio-root")).toBeVisible();
  expect(screen.getByRole("tab", { name: /Retained notes/ })).toBeVisible();
  expect(useTabs.getState().activeTabId).toBe(tabId!);
  expect(useStudioShell.getState().layout).toEqual(layout);
  act(() => useStudioShell.getState().setLayout({ paneSplit: 0.51 }));
  fireEvent(window, new Event("beforeunload"));
  expect(writes).toHaveBeenCalledWith({ key: "studioShell", value: expect.objectContaining({ active: false, layout: { ...layout, paneSplit: 0.51 } }) });
  expect(writes).not.toHaveBeenCalledWith(expect.objectContaining({ key: "desktopShell" }));

  unmount();
  useStudioShell.setState(useStudioShell.getInitialState(), true);
  useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
  mount({ studio: { ...remembered, layout: { ...layout, paneSplit: 0.51 } }, ordinary: { mode: "canvas" } });
  expect(await screen.findByTestId("native-desktop-canvas")).toBeVisible();
  expect(screen.queryByTestId("studio-root")).toBeNull();
});

it.each(["Canvas", "Desktop"] as const)("keeps explicit keyboard intent through delayed preference reads and returns to %s", async (target) => {
  publish(true, true);
  const studio = Promise.withResolvers<unknown>();
  const ordinary = Promise.withResolvers<unknown>();
  const { writes } = mount({ studio: studio.promise, ordinary: ordinary.promise });
  shortcut();
  expect(screen.queryByTestId("studio-root")).toBeNull();
  await act(async () => { studio.resolve(remembered); });
  expect(await screen.findByTestId("studio-root")).toBeVisible();
  expect(useStudioShell.getState().layout).toEqual(layout);
  if (target === "Canvas") await act(async () => { ordinary.resolve({ mode: "canvas" }); });
  fireEvent.click(screen.getByRole("button", { name: "Matrix, switch view" }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^${target}, `) }));
  if (target === "Desktop") await act(async () => { ordinary.resolve({ mode: "canvas" }); });
  expect(await screen.findByTestId(target === "Canvas" ? "native-desktop-canvas" : "native-desktop-workspace")).toBeVisible();
  expect(writes).not.toHaveBeenCalledWith(expect.objectContaining({ key: "studioShell" }));
});

it("drops Studio intent on either flag loss and ignores launch attempts while the flags resolve", async () => {
  mount({ studio: remembered, ordinary: { mode: "canvas" } });
  await screen.findByTestId("native-desktop-canvas");
  shortcut();
  act(() => publish(true, false));
  const menu = await openViewMenu();
  expect(screen.queryByRole("menuitem", { name: "Studio view" })).toBeNull();
  fireEvent.keyDown(menu, { key: "Escape" });
  shortcut();
  act(() => publish(true, true));
  expect(screen.queryByTestId("studio-root")).toBeNull();
  shortcut();
  expect(await screen.findByTestId("studio-root")).toBeVisible();
  act(() => publish(false, true));
  expect(screen.queryByTestId("studio-root")).toBeNull();
  act(() => publish(true, true));
  expect(screen.queryByTestId("studio-root")).toBeNull();
  shortcut();
  expect(await screen.findByTestId("studio-root")).toBeVisible();
});

it("retires an open Studio visit while a replacement production flag source is resolving", async () => {
  publish(true, true);
  mount({ studio: null, ordinary: { mode: "canvas" } });
  await screen.findByTestId("native-desktop-canvas");
  shortcut();
  expect(await screen.findByTestId("studio-root")).toBeVisible();
  act(() => {
    flags = null;
    markDesktopFeatureFlagsReady(null);
    markDesktopFeatureFlagsReady(posthog);
  });
  expect(screen.queryByTestId("studio-root")).toBeNull();
  shortcut();
  act(() => publish(true, true));
  expect(screen.queryByTestId("studio-root")).toBeNull();
  shortcut();
  expect(await screen.findByTestId("studio-root")).toBeVisible();
});

it("ignores generic Studio and invalid requests, modified chords, and the ambient app launcher", async () => {
  publish(true, true);
  mount({ studio: null, ordinary: { mode: "desktop" } });
  await screen.findByTestId("native-desktop-workspace");
  act(() => {
    useStudioShell.getState().setView("studio");
    useStudioShell.getState().setView("invalid" as never);
  });
  expect(screen.queryByTestId("studio-root")).toBeNull();
  shortcut({ altKey: true });
  shortcut({ shiftKey: true });
  shortcut({ repeat: true });
  expect(screen.queryByTestId("studio-root")).toBeNull();
  act(() => useUi.getState().setAppLauncherOpen(true));
  expect(await screen.findByRole("dialog", { name: "App launcher" })).toBeVisible();
  expect(screen.queryByText("Studio", { exact: true })).toBeNull();
  expect(screen.queryByTestId("studio-root")).toBeNull();
});

it("retires an explicit visit on owner change while the real Studio binding read is held", async () => {
  publish(true, true);
  const binding = Promise.withResolvers<Response>();
  const requested = vi.fn();
  const baseUrl = "https://studio-owner.fixture.invalid";
  const api = createApiClient({ baseUrl, getRuntimeSlot: () => "primary", fetchFn: async (url) => {
    const path = new URL(url).pathname;
    if (path === "/api/system/info") { requested(); return binding.promise; }
    return Response.json({ projects: [], workspaces: [], apps: [], items: [] });
  } });
  useConnection.setState({ platformHost: baseUrl, api });
  mount({ studio: null, ordinary: { mode: "desktop" } });
  await screen.findByTestId("native-desktop-workspace");
  expect(requested).not.toHaveBeenCalled();
  shortcut();
  expect(await screen.findByTestId("studio-root")).toBeVisible();
  await waitFor(() => expect(requested).toHaveBeenCalled());

  await act(async () => {
    useConnection.setState({ userId: "replacement-owner", authGeneration: 8 });
    useConnection.setState({ userId: "fixture-owner", authGeneration: 7 });
    binding.resolve(Response.json({ runtime: { machineId: "fixture-machine", runtimeSlot: "primary" } }));
  });
  expect(screen.queryByTestId("studio-root")).toBeNull();
  expect(await screen.findByTestId("native-desktop-workspace")).toBeVisible();
});
