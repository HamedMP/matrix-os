// @vitest-environment jsdom
import React, { createContext, useContext, useState, type ReactElement } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BrainStudioSidebar } from "../../../packages/ui/src/brain/BrainStudioSidebar";
import { studioCommands, studioHost } from "@matrix-os/ui/studio";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useDesktopSurfaces } from "@desktop/renderer/src/stores/desktop-surfaces";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { HerOnboarding } from "../../../packages/ui/src/brain-onboarding/HerOnboarding";
import { createBrainClient, type BrainFetch } from "../../../packages/ui/src/brain/brain-client";
import { rememberWebBuiltinRef } from "../../../shell/src/components/studio/web-studio-model";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <main>Desktop view</main> }));
vi.mock("@/components/studio/WebStudio", () => ({ WebStudio: WebStudioFixture }));
vi.mock("@desktop/renderer/src/features/desktop-shell/NativeDesktopShell", () => ({ default: () => <main>Desktop view</main> }));
vi.mock("@desktop/renderer/src/features/studio/DesktopStudioRoot", () => ({ DesktopStudioRoot: DesktopStudioFixture }));
vi.mock("@desktop/renderer/src/features/settings/SettingsView", () => ({ isSettingsSectionId: () => false }));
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

const OriginsAvailable = createContext({ first: true, second: true });

function SecondOrigin() {
  const [open, setOpen] = useState(false);
  if (!useContext(OriginsAvailable).second) return null;
  return open ? <CompletionOrigin origin="second" /> : (
    <button type="button" onClick={() => setOpen(true)}>Open Her in another pane</button>
  );
}

function WebStudioFixture() {
  const windows = useWindowManager((state) => state.windows);
  const win = windows.find((window) => window.path === BRAIN_BUILTIN_PATH);
  const focusedWindowId = useWindowManager((state) => state.focusedWindowId);
  const { first } = useContext(OriginsAvailable);
  return (
    <>
      {win && <><BrainStudioSidebar /><WebTabSurface key={win.id} win={win} active={focusedWindowId === win.id} /><SecondOrigin /></>}
      {first && <CompletionOrigin origin="first" />}
    </>
  );
}

function DesktopStudioFixture() {
  const tabs = useTabs((state) => state.tabs);
  const activeTabId = useTabs((state) => state.activeTabId);
  const tab = tabs.find((entry) => entry.id === activeTabId && entry.studioRef?.kind === "builtin" && entry.studioRef.path === BRAIN_BUILTIN_PATH);
  const { first } = useContext(OriginsAvailable);
  return (
    <>
      {tab?.studioRef && (
        <><BrainStudioSidebar /><StudioSurfacePane key={tab.id} tabId={tab.id} studioRef={tab.studioRef} active={activeTabId === tab.id} /><SecondOrigin /></>
      )}
      {first && <CompletionOrigin origin="first" />}
    </>
  );
}

let WebTabSurface: typeof import("../../../shell/src/components/studio/WebTabSurfaces").WebTabSurface;
let StudioSurfacePane: typeof import("../../../desktop/src/renderer/src/features/studio/StudioSurfacePane").StudioSurfacePane;
let WebViewHost: typeof import("../../../shell/src/components/studio/WebViewHost").WebViewHost;
let DesktopViewHost: typeof import("../../../desktop/src/renderer/src/features/studio/DesktopViewHost").default;
let registerWebBrain: typeof import("../../../shell/src/components/brain/brain-registrations").registerBrainStudio;
let registerDesktopBrain: typeof import("../../../desktop/src/renderer/src/features/brain/brain-registrations").registerBrainStudio;
let bindDesktopStudioHost: typeof import("../../../desktop/src/renderer/src/features/studio/desktop-studio-host").bindDesktopStudioHost;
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
  ({ bindDesktopStudioHost } = await import("../../../desktop/src/renderer/src/features/studio/desktop-studio-host"));
  ({ useDesktopStudioGate } = await import("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags"));
});

afterEach(() => {
  cleanup();
  removeBrainRegistration?.();
  removeBrainRegistration = undefined;
  fallbackAsk.mockClear();
});

function mountView(view: ReactElement, activeTab: () => string | null) {
  let origins = { first: true, second: true };
  const withOrigins = () => <OriginsAvailable.Provider value={origins}>{view}</OriginsAvailable.Provider>;
  const host = render(withOrigins());
  return {
    activeTab,
    leaveOrigin(origin: keyof typeof origins) {
      origins = { ...origins, [origin]: false };
      host.rerender(withOrigins());
    },
  };
}

function mountWeb(isOwnerSessionCurrent = () => true) {
  useWindowManager.setState({ windows: [], focusedWindowId: null });
  useWebStudioShell.getState().setView("studio");
  removeBrainRegistration = registerWebBrain(studioHost.host);
  rememberWebBuiltinRef({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: BRAIN_BUILTIN_PATH });
  useWindowManager.getState().openWindow("Brain", BRAIN_BUILTIN_PATH, 0);
  const cacheScope = { userId: "owner", runtimeScope: "runtime:home", storageKey: "test-home" };
  return mountView(<WebViewHost sessionId="session" cacheScope={cacheScope} isOwnerSessionCurrent={isOwnerSessionCurrent} />, () => useWindowManager.getState().focusedWindowId);
}

function mountElectron() {
  useTabs.setState({ tabs: [], activeTabId: null });
  const api = { forRuntime: vi.fn() } as NonNullable<ReturnType<typeof useConnection.getState>["api"]>;
  useConnection.setState({ status: "signed-in", userId: "owner", authGeneration: 7, runtimeSlot: "primary", api });
  useDesktopStudioGate.setState({ shell: true });
  useStudioShell.getState().setView("studio");
  const releaseHost = bindDesktopStudioHost();
  const releaseBrain = registerDesktopBrain(studioHost.host);
  removeBrainRegistration = () => { releaseBrain(); releaseHost(); };
  const openBrain = studioCommands.get("brain.open");
  expect(openBrain).toBeDefined();
  openBrain?.run();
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
        { kind: "builtin", path: BRAIN_BUILTIN_PATH, computerId: STUDIO_LOCAL_COMPUTER_ID },
      ]);
    },
  },
];

const completion = () => screen.findByRole("dialog", { name: "Brain setup finished" });
const askInput = () => screen.findByRole("textbox", { name: "Ask your brain" });
const ask = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Ask your brain" }));

it.each(hosts)("$label reopens Ask twice from detached Her on the same Brain tab", async ({ mountHost, verifyDesktop, verifyBrain }) => {
  const { activeTab, leaveOrigin } = mountHost();
  const originalTab = activeTab();
  expect(originalTab).toBeTruthy();
  const first = await completion();
  expect(screen.getByTestId("her-first-origin")).toBeInTheDocument();
  act(() => { expect(studioHost.host.showDesktop?.()).toBe(true); });
  expect(screen.getByText("Desktop view")).toBeVisible();
  expect(screen.queryByTestId("her-first-origin")).not.toBeInTheDocument();
  leaveOrigin("first");
  verifyDesktop();
  ask(first);

  expect(await askInput()).toBeVisible();
  expect(first).not.toBeInTheDocument();
  expect(screen.queryByText("Desktop view")).not.toBeInTheDocument();
  expect(activeTab()).toBe(originalTab);
  const sidebar = screen.getByRole("navigation", { name: "Brain views" });
  fireEvent.click(within(sidebar).getByRole("button", { name: /^Search/ }));
  const search = screen.getByRole("textbox", { name: "Search your brain" });
  expect(search).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Open Her in another pane" }));
  const second = await completion();
  expect(second).not.toBe(first);
  leaveOrigin("second");
  expect(screen.queryByTestId("her-second-origin")).not.toBeInTheDocument();
  expect(search).toBeInTheDocument();
  ask(second);

  expect(await askInput()).toBeVisible();
  expect(screen.getByRole("navigation", { name: "Brain views" })).toBe(sidebar);
  expect(activeTab()).toBe(originalTab);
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

it("refuses the Web Desktop destination as soon as the live session changes", async () => {
  let current = true;
  mountWeb(() => current);
  await completion();
  const showDesktop = studioHost.host.showDesktop;
  current = false;
  act(() => { expect(showDesktop?.()).toBe(false); });
  expect(screen.queryByText("Desktop view")).not.toBeInTheDocument();
});

it("does not route or fall back to Ask when the Web session expires before React receives it", async () => {
  let current = true;
  mountWeb(() => current);
  const dialog = await completion();
  await screen.findByRole("navigation", { name: "Brain views", hidden: true });
  current = false;
  ask(dialog);
  expect(screen.queryByRole("textbox", { name: "Ask your brain" })).not.toBeInTheDocument();
  expect(fallbackAsk).not.toHaveBeenCalled();
  expect(dialog).not.toBeInTheDocument();
  expect(screen.getByTestId("her-first-origin")).toBeInTheDocument();
});

it("does not fall back to Ask when the Electron generation changes before React receives it", async () => {
  mountElectron();
  const dialog = await completion();
  act(() => {
    useConnection.setState({ authGeneration: 8 });
    ask(dialog);
    expect(fallbackAsk).not.toHaveBeenCalled();
  });
  expect(screen.queryByRole("textbox", { name: "Ask your brain" })).not.toBeInTheDocument();
});

it("does not replay Her Ask when ordinary Electron Brain remounts", async () => {
  const { activeTab, leaveOrigin } = mountElectron();
  const originalTab = activeTab();
  ask(await completion());
  expect(await askInput()).toBeVisible();
  leaveOrigin("first");
  const sidebar = screen.getByRole("navigation", { name: "Brain views" });
  fireEvent.click(within(sidebar).getByRole("button", { name: /^Search/ }));
  expect(screen.getByRole("textbox", { name: "Search your brain" })).toBeVisible();

  act(() => { expect(studioHost.host.showDesktop?.()).toBe(true); });
  expect(screen.getByText("Desktop view")).toBeVisible();
  expect(sidebar).not.toBeInTheDocument();
  act(() => {
    useStudioShell.getState().setView("studio");
    studioCommands.get("brain.open")?.run();
  });

  expect(await screen.findByRole("heading", { name: "Your brain is empty" })).toBeVisible();
  const reopenedSidebar = screen.getByRole("navigation", { name: "Brain views" });
  expect(reopenedSidebar).not.toBe(sidebar);
  expect(screen.queryByRole("textbox", { name: "Ask your brain" })).not.toBeInTheDocument();
  expect(activeTab()).toBe(originalTab);

  fireEvent.click(screen.getByRole("button", { name: "Open Her in another pane" }));
  const next = await completion();
  leaveOrigin("second");
  ask(next);
  expect(await askInput()).toBeVisible();
  expect(next).not.toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Brain views" })).toBe(reopenedSidebar);
  expect(activeTab()).toBe(originalTab);
});
