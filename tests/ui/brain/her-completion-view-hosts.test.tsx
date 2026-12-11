// @vitest-environment jsdom
import React, { createContext, useContext, useState, type ReactElement } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BrainStudioSidebar } from "../../../packages/ui/src/brain/BrainStudioSidebar";
import { studioHost } from "@matrix-os/ui/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useDesktopSurfaces } from "@desktop/renderer/src/stores/desktop-surfaces";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { HerOnboarding } from "../../../packages/ui/src/brain-onboarding/HerOnboarding";
import { createBrainClient, type BrainFetch } from "../../../packages/ui/src/brain/brain-client";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <main>Desktop view</main> }));
vi.mock("@/components/studio/WebStudio", () => ({ WebStudio: WebStudioFixture }));
vi.mock("@desktop/renderer/src/features/desktop-shell/NativeDesktopShell", () => ({ default: () => <main>Desktop view</main> }));
vi.mock("@desktop/renderer/src/features/studio/DesktopStudioRoot", () => ({ DesktopStudioRoot: DesktopStudioFixture }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));
vi.mock("@/lib/os-view-state-client", async (load) => ({
  ...(await load<object>()),
  patchWebOsViewState: vi.fn(async () => undefined),
}));
vi.mock("@/components/AppViewer", () => ({ AppViewer: () => null }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("@/components/studio/WebChatSurface", () => ({ WebChatSurface: () => null }));
vi.mock("@/components/brain/shell-brain-client", () => ({ createShellBrainClient: makeBrainClient }));
vi.mock("@desktop/renderer/src/features/brain/desktop-brain-client", () => ({ createDesktopBrainClient: makeBrainClient }));
// Vitest does not provide Next's client-only chunk loader. Mount the actual receiver.
vi.mock("@/components/brain/LazyShellBrain", async () => ({ LazyShellBrain: (await import("@/components/brain/ShellBrain")).default }));

const at = "2026-12-10T12:00:00Z";
const savedCompletion: BrainFetch = async (path) => {
  switch (path) {
    case "/api/brain/onboarding":
      return Response.json({ session: {
        id: "11111111-1111-4111-8111-111111111111", stage: "done", revision: 3, noted: [], transcript: [],
        notedBy: { kind: "local_rules", label: "On this computer" }, startedAt: at, expiresAt: at,
      } });
    case "/api/brain/onboarding/summary":
      return Response.json({ apps: [], notes: 1, noted: 1, people: 0 });
    case "/api/brain/onboarding/voice":
      return Response.json({ available: false, briefId: null });
    default:
      throw new Error(`Unexpected Her request ${path}`);
  }
};

function makeBrainClient() {
  return createBrainClient({ fetch: async (path) => {
    switch (path) {
      case "/api/brain/status":
        return Response.json({ enabled: true, state: "ready", computerName: "Main computer", vaultPath: "~/brain", noteCount: 0, initialized: true, checkedAt: at });
      case "/api/brain/vault/tree?dir=":
        return Response.json({ dir: "", entries: [], nextCursor: null });
      case "/api/brain/index":
        return Response.json({ mode: "native", indexed: 0, limitReached: false });
      case "/api/brain/settings":
        return Response.json({ paused: false, pausedAt: null, revision: 1 });
      case "/api/brain/onboarding":
        return Response.json({ session: null });
      default:
        throw new Error(`Unexpected Brain request ${path}`);
    }
  } });
}

const fallbackAsk = vi.fn();

function CompletionOrigin({ origin }: { origin: "first" | "second" }) {
  const [present, setPresent] = useState(true);
  if (!present) return null;
  return (
    <section aria-label={`Her ${origin} origin`} data-testid={`her-${origin}-origin`}>
      <HerOnboarding fetch={savedCompletion} onAsk={fallbackAsk} onClose={() => setPresent(false)} />
    </section>
  );
}

const SecondOriginAvailable = createContext(true);

function SecondOrigin() {
  const [open, setOpen] = useState(false);
  if (!useContext(SecondOriginAvailable)) return null;
  return open ? <CompletionOrigin origin="second" /> : (
    <button type="button" onClick={() => setOpen(true)}>Open Her in another pane</button>
  );
}

function WebStudioFixture() {
  const windows = useWindowManager((state) => state.windows);
  const win = windows.find((window) => window.path === BRAIN_BUILTIN_PATH);
  const focusedWindowId = useWindowManager((state) => state.focusedWindowId);
  return (
    <>
      {win ? <><BrainStudioSidebar /><WebTabSurface key={win.id} win={win} active={focusedWindowId === win.id} /><SecondOrigin /></>
        : <CompletionOrigin origin="first" />}
    </>
  );
}

function DesktopStudioFixture() {
  const tabs = useTabs((state) => state.tabs);
  const tab = tabs.find((entry) => entry.studioRef?.kind === "builtin" && entry.studioRef.path === BRAIN_BUILTIN_PATH);
  const activeTabId = useTabs((state) => state.activeTabId);
  return (
    <>
      {tab?.studioRef ? (
        <><BrainStudioSidebar /><StudioSurfacePane key={tab.id} tabId={tab.id} studioRef={tab.studioRef} active={activeTabId === tab.id} /><SecondOrigin /></>
      ) : <CompletionOrigin origin="first" />}
    </>
  );
}

let WebTabSurface: typeof import("../../../shell/src/components/studio/WebTabSurfaces").WebTabSurface;
let StudioSurfacePane: typeof import("../../../desktop/src/renderer/src/features/studio/StudioSurfacePane").StudioSurfacePane;
let WebViewHost: typeof import("../../../shell/src/components/studio/WebViewHost").WebViewHost;
let DesktopViewHost: typeof import("../../../desktop/src/renderer/src/features/studio/DesktopViewHost").default;
let registerWebBrain: typeof import("../../../shell/src/components/brain/brain-registrations").registerBrainStudio;
let registerDesktopBrain: typeof import("../../../desktop/src/renderer/src/features/brain/brain-registrations").registerBrainStudio;
let useDesktopStudioGate: typeof import("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags").useDesktopStudioGate;
let removeBrainRegistration: (() => void) | undefined;

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  const enabled = "studio_v2,studio_v2_shell,studio_v2_brain";
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", enabled);
  vi.stubEnv("VITE_MATRIX_FLAGS", enabled);
  ({ WebTabSurface } = await import("../../../shell/src/components/studio/WebTabSurfaces"));
  ({ StudioSurfacePane } = await import("../../../desktop/src/renderer/src/features/studio/StudioSurfacePane"));
  ({ WebViewHost } = await import("../../../shell/src/components/studio/WebViewHost"));
  ({ default: DesktopViewHost } = await import("../../../desktop/src/renderer/src/features/studio/DesktopViewHost"));
  ({ registerBrainStudio: registerWebBrain } = await import("../../../shell/src/components/brain/brain-registrations"));
  ({ registerBrainStudio: registerDesktopBrain } = await import("../../../desktop/src/renderer/src/features/brain/brain-registrations"));
  ({ useDesktopStudioGate } = await import("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags"));
});

afterEach(() => {
  cleanup();
  removeBrainRegistration?.();
  removeBrainRegistration = undefined;
  fallbackAsk.mockClear();
});

function mountView(view: ReactElement, activeTab: () => string | null) {
  const withOrigin = (available: boolean) => <SecondOriginAvailable.Provider value={available}>{view}</SecondOriginAvailable.Provider>;
  const host = render(withOrigin(true));
  return { activeTab, leaveSecondOrigin: () => host.rerender(withOrigin(false)) };
}

function mountWeb() {
  useWindowManager.setState({ windows: [], focusedWindowId: null });
  useWebStudioShell.getState().setView("studio");
  removeBrainRegistration = registerWebBrain(studioHost.host);
  const cacheScope = { userId: "owner", runtimeScope: "runtime:home", storageKey: "test-home" };
  return mountView(<WebViewHost sessionId="session" cacheScope={cacheScope} />, () => useWindowManager.getState().focusedWindowId);
}

function mountElectron() {
  useTabs.setState({ tabs: [], activeTabId: null });
  const api = { forRuntime: vi.fn() } as NonNullable<ReturnType<typeof useConnection.getState>["api"]>;
  useConnection.setState({ status: "signed-in", userId: "owner", authGeneration: 7, runtimeSlot: "primary", api });
  useDesktopStudioGate.setState({ shell: true });
  useStudioShell.getState().setView("studio");
  removeBrainRegistration = registerDesktopBrain(studioHost.host);
  return mountView(<DesktopViewHost overlayOpen={false} />, () => useTabs.getState().activeTabId);
}

const hosts = [
  {
    label: "Web", mountHost: mountWeb,
    verifyDesktop: () => expect(useWebStudioShell.getState().active).toBe(false),
    verifyBrain: () => expect(useWindowManager.getState().windows.map((win) => win.path)).toEqual([BRAIN_BUILTIN_PATH]),
  },
  {
    label: "Electron", mountHost: mountElectron,
    verifyDesktop: () => expect(useDesktopSurfaces.getState().workspaceView).toBe("desktop"),
    verifyBrain: () => {
      expect(useDesktopSurfaces.getState().workspaceView).toBe("tabs");
      expect(useTabs.getState().tabs.map((tab) => tab.studioRef)).toMatchObject([
        { kind: "builtin", path: BRAIN_BUILTIN_PATH, computerId: "computer:primary" },
      ]);
    },
  },
];

const completion = () => screen.findByRole("dialog", { name: "Brain setup finished" });
const askInput = () => screen.findByRole("textbox", { name: "Ask your brain" });
const ask = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Ask your brain" }));

it.each(hosts)("$label reopens Ask twice from detached Her on the same Brain tab", async ({ mountHost, verifyDesktop, verifyBrain }) => {
  const { activeTab, leaveSecondOrigin } = mountHost();
  const first = await completion();
  expect(screen.getByTestId("her-first-origin")).toBeInTheDocument();
  act(() => { expect(studioHost.host.showDesktop?.()).toBe(true); });
  expect(screen.getByText("Desktop view")).toBeVisible();
  expect(screen.queryByTestId("her-first-origin")).not.toBeInTheDocument();
  verifyDesktop();
  ask(first);

  expect(await askInput()).toBeVisible();
  expect(first).not.toBeInTheDocument();
  expect(screen.queryByText("Desktop view")).not.toBeInTheDocument();
  const firstTab = activeTab();
  expect(firstTab).toBeTruthy();
  const sidebar = screen.getByRole("navigation", { name: "Brain views" });
  fireEvent.click(within(sidebar).getByRole("button", { name: /^Search/ }));
  const search = screen.getByRole("textbox", { name: "Search your brain" });
  expect(search).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Open Her in another pane" }));
  const second = await completion();
  expect(second).not.toBe(first);
  leaveSecondOrigin();
  expect(screen.queryByTestId("her-second-origin")).not.toBeInTheDocument();
  expect(search).toBeInTheDocument();
  ask(second);

  expect(await askInput()).toBeVisible();
  expect(screen.getByRole("navigation", { name: "Brain views" })).toBe(sidebar);
  expect(activeTab()).toBe(firstTab);
  expect(second).not.toBeInTheDocument();
  verifyBrain();
  expect(fallbackAsk).not.toHaveBeenCalled();
});

it.each(hosts)("$label Start opens Desktop from completion", async ({ mountHost, verifyDesktop }) => {
  mountHost();
  const dialog = await completion();
  fireEvent.click(within(dialog).getByRole("button", { name: "Start using Matrix" }));
  expect(screen.getByText("Desktop view")).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).not.toBeInTheDocument();
  verifyDesktop();
});
