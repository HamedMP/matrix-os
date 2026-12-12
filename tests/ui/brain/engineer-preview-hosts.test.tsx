// @vitest-environment gateway-renderer
import React, { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import { railItems, sidebarPanes, studioCommands, studioHost, tabSurfaces, visibleEntries, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { registerBrainStudio as registerWeb } from "../../../shell/src/components/brain/brain-registrations";
import { registerBrainStudio as registerElectron } from "../../../desktop/src/renderer/src/features/brain/brain-registrations";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { useTabs } from "../../../desktop/src/renderer/src/stores/tabs";
import { openNativeTabFromOsViewPath, registerNativeTabPathAdapter } from "../../../desktop/src/renderer/src/features/desktop-shell/native-os-view-persistence";
import { studioNativeTabPathAdapter } from "../../../desktop/src/renderer/src/features/studio/studio-native-path-adapter";
import { WebComputerBindingProvider } from "../../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { createDefaultOsViewDocument, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useDesktopStudioGate } from "../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags";
import DesktopViewHost from "../../../desktop/src/renderer/src/features/studio/DesktopViewHost";
import { useDesktopSurfaces } from "../../../desktop/src/renderer/src/stores/desktop-surfaces";
import { useNativeDesktopMode } from "../../../desktop/src/renderer/src/stores/native-desktop-mode";
import { useStudioShell } from "../../../desktop/src/renderer/src/stores/studio/studio-shell";
import { bindDesktopStudioHost } from "../../../desktop/src/renderer/src/features/studio/desktop-studio-host";
import { runShortcutAction } from "../../../desktop/src/renderer/src/features/mission-control/shortcuts";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "../../../desktop/src/shared/request-session";
import { createBrainHarness, OWNER, type BrainHarness } from "../../gateway/brain/brain-test-support.js";

const nativeFlags = vi.hoisted(() => ({ brain: true }));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", async (load) => ({
  ...await load<typeof import("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags")>(),
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_brain" && nativeFlags.brain,
  isDesktopStudioFlagOn: (flag: string) => flag === "studio_v2_brain" && nativeFlags.brain,
}));
vi.mock("next/dynamic", async () => ({ default: (await import("react")).lazy }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://ambient.invalid" }));
vi.mock("../../../packages/ui/src/brain/capture-queue.js", async (load) => {
  const queue = await load<typeof import("../../../packages/ui/src/brain/capture-queue.js")>();
  const storage = new Map<string, ReturnType<typeof queue.memoryCaptureStorage>>();
  return { ...queue, indexedDbCaptureStorage: (scope: string) => {
    let current = storage.get(scope);
    if (!current) { current = queue.memoryCaptureStorage(); storage.set(scope, current); }
    return current;
  } };
});

const path = "Inbox/Preview.md";
const mainText = "# Main note\n\nWritten on Main.";
const laptopText = "# Laptop note\n\nWritten on Laptop.";
const editedText = "# Laptop edit\n\nSaved on Laptop.";
const primary = { ownerId: OWNER, machineId: "machine-main", runtimeSlot: "primary" } as const;
const target = { ownerId: OWNER, machineId: "machine-laptop", runtimeSlot: "owned-9a7e0001" } as const;
let ambient: BrainHarness;
let selected: BrainHarness;

beforeAll(async () => {
  ambient = await createBrainHarness({ env: { MATRIX_MACHINE_ID: primary.machineId, MATRIX_RUNTIME_SLOT: primary.runtimeSlot, MATRIX_COMPUTER_NAME: "Main computer" } });
  selected = await createBrainHarness({ env: { MATRIX_MACHINE_ID: target.machineId, MATRIX_RUNTIME_SLOT: target.runtimeSlot, MATRIX_COMPUTER_NAME: "QA Laptop" } });
  for (const [harness, content] of [[ambient, mainText], [selected, laptopText]] as const) {
    expect((await harness.request("/notes", { method: "PUT", body: JSON.stringify({ path, content, baseEtag: null }) })).status).toBe(200);
  }
});

afterEach(() => { cleanup(); useDesktopStudioGate.setState({ shell: null }); vi.unstubAllGlobals(); });
afterAll(async () => { await selected?.close(); await ambient?.close(); });

function through(harness: BrainHarness, url: string, init?: RequestInit) {
  const { pathname, search } = new URL(url, "https://ambient.invalid");
  if (!pathname.startsWith("/api/brain/")) return Promise.resolve(new Response(null, { status: 404 }));
  return harness.request(`${pathname.slice("/api/brain".length)}${search}`, init);
}

it.each([["Web", registerWeb], ["Electron", registerElectron]] as const)("%s rail and palette open the selected owner's vault", async (_host, register) => {
  const abort = new AbortController();
  const ambientFetch = vi.fn((url: string, init?: RequestInit) => through(ambient, url, init));
  vi.stubGlobal("fetch", ambientFetch);
  const previous = useConnection.getState();
  useConnection.setState({ api: createApiClient({ baseUrl: "https://ambient.invalid", getRuntimeSlot: () => "primary", fetchFn: ambientFetch }), runtimeSlot: "primary" });
  const store = createComputerBindingStore({ status: "bound", binding: {
    kind: "hosted", computerId: `computer:${target.runtimeSlot}`, generation: 1, signal: abort.signal, target,
    request: createBindingRequest({ target, signal: abort.signal, transport: (url, init) => through(selected, url, init) }),
  } });
  const openTab = vi.fn<(ref: TabSurfaceProps["tabRef"]) => void>();
  const unregister = register({ openTab, openSettings: vi.fn() });
  const reread = () => `/notes?path=${encodeURIComponent(path)}`;

  try {
    expect(visibleEntries(railItems.list(), () => false).some((entry) => entry.id === "brain")).toBe(false);
    railItems.get("brain")!.onSelect!();
    studioCommands.get("brain.open")!.run();
    expect(openTab).toHaveBeenCalledTimes(2);
    const ref = openTab.mock.calls[0]![0];
    expect(openTab.mock.calls[1]![0]).toEqual(ref);
    const Surface = tabSurfaces.get("builtin:__brain__")!.component;
    const Sidebar = sidebarPanes.get("brain")!.component;
    const mount = () => render(<ComputerBindingContext.Provider value={store}>
      <Sidebar />
      <Suspense fallback={<div>Loading Brain</div>}><Surface active tabId="brain" tabRef={ref} /></Suspense>
    </ComputerBindingContext.Provider>);
    const view = mount();
    const sidebar = await screen.findByRole("complementary", { name: "Brain" });
    expect(sidebar.closest(".mxb-studio-sidebar")).toBeTruthy();
    expect(sidebar.closest(".ph-no-capture")).toBeTruthy();
    const vault = within(await screen.findByRole("tree", { name: "Vault" }));
    fireEvent.click(await vault.findByRole("treeitem", { name: /^Inbox/ }));
    fireEvent.click(await vault.findByRole("treeitem", { name: "Preview" }));
    const note = await screen.findByRole("heading", { name: /^(Main|Laptop) note$/ });
    expect(note.textContent).toBe("Laptop note");
    expect(note.closest(".ph-no-capture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Note text" });
    expect(editor.closest(".ph-no-capture")).toBeTruthy();
    fireEvent.change(editor, { target: { value: editedText } });
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    await waitFor(async () => expect(await (await selected.request(reread())).json()).toMatchObject({ content: editedText }));
    expect(await (await ambient.request(reread())).json()).toMatchObject({ content: mainText });

    fireEvent.click(screen.getByRole("button", { name: "Graph" }));
    const graph = await screen.findByRole("region", { name: "Graph" });
    expect(graph.closest(".ph-no-capture")).toBeTruthy();
    const canvas = await within(graph).findByLabelText(/^Graph of [1-9]\d* notes$/);
    expect(canvas.tabIndex).toBe(0);
    fireEvent.keyDown(canvas, { key: "Home" });
    expect(within(graph).getByRole("status").textContent).toMatch(/selected$/);
    view.unmount();
    mount();
    const reopened = within(await screen.findByRole("tree", { name: "Vault" }));
    fireEvent.click(await reopened.findByRole("treeitem", { name: /^Inbox/ }));
    fireEvent.click(await reopened.findByRole("treeitem", { name: "Preview" }));
    expect(await screen.findByRole("heading", { name: "Laptop edit" })).toBeTruthy();
    expect(ambientFetch).not.toHaveBeenCalled();

    await act(async () => { abort.abort(); store.set({ status: "unbound", computerId: `computer:${target.runtimeSlot}`, reason: "offline" }); });
    expect(screen.queryByRole("heading", { name: "Laptop edit" })).toBeNull();
    expect(screen.getByText("Brain couldn't connect to this computer.")).toBeTruthy();
  } finally {
    cleanup();
    abort.abort();
    unregister();
    useConnection.setState(previous);
    await selected.request("/notes", { method: "PUT", body: JSON.stringify({ path, content: laptopText, baseEtag: (await (await selected.request(reread())).json()).etag }) });
  }
});

it("the owner vault refuses reads and writes that reach a different machine", async () => {
  const cached = await (await ambient.request(`/notes?path=${encodeURIComponent(path)}`)).json();
  const abort = new AbortController();
  const request = createBindingRequest({ target, signal: abort.signal, transport: (url, init) => through(ambient, url, init) });
  try {
    const read = await request(`/api/brain/notes?path=${encodeURIComponent(path)}`, { expectedTarget: true });
    const response = await request("/api/brain/notes", { method: "PUT", body: { path, baseEtag: cached.etag, content: "Wrong machine" } });
    expect.soft(read.status).toBe(403);
    expect.soft(response.status).toBe(403);
    expect(await (await ambient.request(`/notes?path=${encodeURIComponent(path)}`)).json()).toMatchObject({ content: mainText });
  } finally {
    abort.abort();
  }
});

it.each(["pending debounce", "in-flight request"])("recovers a %s only on the original vault", async (phase) => {
  const laptop = new AbortController();
  const other = new AbortController();
  const restored = new AbortController();
  const putStarted = vi.fn();
  const bind = (identity: typeof primary | typeof target, lifetime: AbortController, harness: BrainHarness, generation: number) => ({
    status: "bound" as const,
    binding: {
      kind: "hosted" as const, computerId: `computer:${identity.runtimeSlot}`, target: identity, generation, signal: lifetime.signal,
      request: createBindingRequest({ target: identity, signal: lifetime.signal, transport: (url, init) => {
        if (lifetime === laptop && init.method === "PUT") {
          putStarted();
          return new Promise<Response>((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
          });
        }
        return through(harness, url, init);
      } }),
    },
  });
  const store = createComputerBindingStore(bind(target, laptop, selected, 1));
  const unregister = registerElectron({
    openTab: (ref) => useTabs.getState().openTab({ kind: "studio", title: "Brain", studioRef: ref, closable: true }),
    openSettings: vi.fn(),
  });
  const Surface = tabSurfaces.get("builtin:__brain__")!.component;
  const draft = "# Unsaved laptop edit\n\nKeep this text.";
  const unregisterRestore = registerNativeTabPathAdapter(studioNativeTabPathAdapter);
  const reopenBrain = () => studioCommands.get("brain.open")!.run();
  const previousTabs = useTabs.getState();
  const previousConnection = useConnection.getState();
  const previousOperator = window.operator;
  let slot: string = target.runtimeSlot;
  let generation = 1;
  window.operator = {
    invoke: vi.fn(async (channel: string, input: unknown) => {
      if (channel === "runtime:select") {
        slot = (input as { slot: string }).slot;
        generation++;
        if (slot === primary.runtimeSlot) {
          laptop.abort();
          store.set(bind(primary, other, ambient, generation));
        } else {
          other.abort();
          store.set(bind(target, restored, selected, generation));
        }
      }
      return { signedIn: true, userId: OWNER, handle: "qa-owner", platformHost: "https://platform.invalid", runtimeSlot: slot, authGeneration: generation };
    }),
    on: () => () => undefined,
  };
  function ElectronBrainTab() {
    const active = useTabs((state) => state.tabs.find((tab) => tab.id === state.activeTabId));
    return active?.studioRef ? <Surface key={active.id} active tabId={active.id} tabRef={active.studioRef} /> : null;
  }
  try {
    useConnection.setState({ runtimeSlot: slot });
    useDesktopStudioGate.setState({ shell: true });
    expect(openNativeTabFromOsViewPath("__brain__")).toBe(true);
    const restoredTabId = useTabs.getState().activeTabId;
    render(<ComputerBindingContext.Provider value={store}>
      <Suspense fallback={<div>Loading Brain</div>}><ElectronBrainTab /></Suspense>
    </ComputerBindingContext.Provider>);
    const vault = within(await screen.findByRole("tree", { name: "Vault" }));
    fireEvent.click(await vault.findByRole("treeitem", { name: /^Inbox/ }));
    fireEvent.click(await vault.findByRole("treeitem", { name: "Preview" }));
    await screen.findByRole("heading", { name: "Laptop note" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Note text" });
    fireEvent.change(editor, { target: { value: draft } });
    if (phase === "in-flight request") {
      fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
      expect(putStarted).toHaveBeenCalledOnce();
    }
    act(() => { studioCommands.get("brain.capture")!.run(); });
    expect(useTabs.getState().tabs).toHaveLength(1);
    expect(useTabs.getState().activeTabId).toBe(restoredTabId);
    const capture = within(await screen.findByRole("dialog", { name: "Capture to Brain" })).getByRole("textbox", { name: "Capture text" });
    fireEvent.keyDown(capture, { key: "Escape" });
    act(reopenBrain);
    expect(useTabs.getState().activeTabId).toBe(restoredTabId);
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveProperty("value", draft);

    await act(async () => { await useConnection.getState().selectRuntime(primary.runtimeSlot); });
    expect(useTabs.getState().tabs).toEqual([]);
    act(reopenBrain);
    await screen.findByRole("tree", { name: "Vault" });
    expect(screen.queryByText("Unsaved laptop edit")).toBeNull();
    await act(async () => { await useConnection.getState().selectRuntime(target.runtimeSlot); });
    expect(useTabs.getState().tabs).toEqual([]);
    act(reopenBrain);
    const heading = await screen.findByRole("heading", { name: "Unsaved laptop edit" });
    const notePanel = within(screen.getByRole("region", { name: "Preview" }));
    expect(heading.closest(".ph-no-capture")).toBeTruthy();
    expect(screen.getByText("Unsaved edit recovered")).toBeTruthy();
    expect(await (await ambient.request(`/notes?path=${encodeURIComponent(path)}`)).json()).toMatchObject({ content: mainText });
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(async () => expect(await (await selected.request(`/notes?path=${encodeURIComponent(path)}`)).json()).toMatchObject({ content: draft }));
    await notePanel.findByText(/^Edited /);
  } finally {
    await act(async () => { laptop.abort(); other.abort(); restored.abort(); cleanup(); });
    unregister();
    unregisterRestore();
    window.operator = previousOperator;
    useTabs.setState(previousTabs);
    useConnection.setState(previousConnection);
    const saved = await (await selected.request(`/notes?path=${encodeURIComponent(path)}`)).json();
    expect((await selected.request("/notes", { method: "PUT", body: JSON.stringify({ path, content: laptopText, baseEtag: saved.etag }) })).status).toBe(200);
  }
});

it("replays an offline capture only into the vault that queued it", async () => {
  const laptop = new AbortController();
  const other = new AbortController();
  const restored = new AbortController();
  const recordReplay = vi.fn();
  const bind = (identity: typeof primary | typeof target, lifetime: AbortController, harness: BrainHarness, generation: number) => ({
    status: "bound" as const,
    binding: {
      kind: "hosted" as const, computerId: `computer:${identity.runtimeSlot}`, target: identity, generation, signal: lifetime.signal,
      request: createBindingRequest({ target: identity, signal: lifetime.signal, transport: async (url, init) => {
        if (url === "/api/brain/captures" && init.method === "POST") {
          if (lifetime === laptop) return new Response(null, { status: 503 });
          recordReplay(identity.runtimeSlot);
        }
        return through(harness, url, init);
      } }),
    },
  });
  const store = createComputerBindingStore(bind(target, laptop, selected, 1));
  const unregister = registerElectron({ openTab: vi.fn(), openSettings: vi.fn() });
  const Surface = tabSurfaces.get("builtin:__brain__")!.component;
  try {
    render(<ComputerBindingContext.Provider value={store}>
      <Suspense fallback={<div>Loading Brain</div>}><Surface active tabId="brain" tabRef={{ kind: "builtin", computerId: "local", path: "__brain__" }} /></Suspense>
    </ComputerBindingContext.Provider>);
    await screen.findByRole("tree", { name: "Vault" });
    fireEvent.keyDown(window, { key: "c", ctrlKey: true, shiftKey: true });
    const text = within(await screen.findByRole("dialog", { name: "Capture to Brain" })).getByRole("textbox", { name: "Capture text" });
    fireEvent.change(text, { target: { value: "Only replay this on Laptop." } });
    fireEvent.keyDown(text, { key: "Enter" });
    await screen.findByText("1 waiting to send");

    await act(async () => { laptop.abort(); store.set(bind(primary, other, ambient, 2)); });
    await screen.findByText(/^Main computer.* · synced/);
    await act(async () => { other.abort(); store.set(bind(target, restored, selected, 3)); });
    await waitFor(() => expect(recordReplay.mock.calls).toEqual([[target.runtimeSlot]]));
    await screen.findByText("Sent 1 saved capture");
  } finally {
    laptop.abort();
    other.abort();
    restored.abort();
    cleanup();
    unregister();
  }
});

it("opens an indexed note through the real Web provider for a typed hosted Brain tab", async () => {
  const handle = "qa-owner";
  const mainRoute = `/vm/${handle}/~runtime/${primary.runtimeSlot}`;
  const selectedRoute = `/vm/${handle}/~runtime/${target.runtimeSlot}`;
  const session = { key: "owner-session", isCurrent: () => true, token: async () => "test-owner-token" };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname, search } = new URL(url, window.location.origin);
    if (pathname === "/api/auth/computers") return Response.json({
      items: [{ handle, runtimeSlot: target.runtimeSlot, gatewayPath: `/vm/${handle}?runtime=${target.runtimeSlot}`,
        kind: "owned", label: "QA Laptop", availability: "available", capabilities: [] }],
      selectedSlot: null, hasMore: false, limit: 20,
    });
    if (pathname === mainRoute + "/api/system/info") return Response.json({ runtime: { ...primary, handle } });
    if (pathname === selectedRoute + "/api/system/info") return Response.json({ runtime: { ...target, handle } });
    if (pathname.startsWith(mainRoute + "/api/brain/")) return through(ambient, pathname.slice(mainRoute.length) + search, init);
    if (pathname.startsWith(selectedRoute + "/api/brain/")) return through(selected, pathname.slice(selectedRoute.length) + search, init);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const unregister = registerWeb({ openTab: vi.fn(), openSettings: vi.fn() });
  const Surface = tabSurfaces.get("builtin:__brain__")!.component;
  const page = (enabled: boolean) => <WebComputerBindingProvider enabled={enabled} ownerId={OWNER}
    gatewayUrl={window.location.origin + mainRoute} session={session}>
    <Suspense fallback={<div>Loading Brain</div>}>
      <Surface active tabId="brain" tabRef={{ kind: "builtin", computerId: `computer:${target.runtimeSlot}`, path: "__brain__" }} />
    </Suspense>
  </WebComputerBindingProvider>;
  try {
    const view = render(page(true));
    fireEvent.click(await screen.findByRole("button", { name: /^Search/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Search your brain" }), { target: { value: "Written" } });
    fireEvent.click(await screen.findByRole("button", { name: "Open note" }));
    const note = await within(await screen.findByRole("region", { name: "Preview" })).findByRole("heading", { name: /^(Main|Laptop) note$/ });
    expect(note.textContent).toBe("Laptop note");
    const noteRequest = fetcher.mock.calls.find(([url]) => url.includes(selectedRoute + "/api/brain/notes?"));
    expect(noteRequest?.[1]?.credentials).toBe("omit");
    const headers = new Headers(noteRequest?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-owner-token");
    expect(parseChatExpectedTargetHeader(headers.get("x-matrix-expected-target") ?? undefined)).toEqual({ status: "present", target });
    expect(fetcher.mock.calls.some(([url]) => url.includes(mainRoute + "/api/brain/"))).toBe(false);
    view.rerender(page(false));
    await screen.findByText("Brain couldn't connect to this computer.");
    expect(screen.queryByRole("heading", { name: /^(Main|Laptop) note$/ })).toBeNull();
  } finally {
    await act(async () => cleanup());
    unregister();
  }
});

it.each(["restore", "capture", "off", "brain-off-restore", "studio-off-restore", "navigate-desktop", "navigate-canvas"] as const)("classic DesktopViewHost preserves the exact Brain entry via %s", async (entry) => {
  const navigationMode = entry === "navigate-desktop" ? "desktop" : entry === "navigate-canvas" ? "canvas" : null;
  nativeFlags.brain = entry !== "off" && entry !== "brain-off-restore" && !navigationMode;
  const previousOperator = window.operator;
  window.operator = {
    invoke: vi.fn(async (channel: string) => channel === "state:get" ? { value: { mode: "desktop" } } : { ok: true }),
    on: vi.fn(() => () => undefined),
  } as typeof window.operator;
  const document = createDefaultOsViewDocument();
  const savedBrain = { path: "__brain__", title: "Brain", state: "open" } as const;
  const savedBounds = { path: "__brain__", x: 120, y: 120, width: 650, height: 480 };
  const savedCanvasBounds = { ...savedBounds, x: -180, y: 310, width: 720 };
  if (entry === "restore" || entry.endsWith("-restore") || navigationMode) {
    document.apps = [savedBrain];
    document.desktop.windows = [savedBounds];
    document.canvas.windows = [savedCanvasBounds];
  }
  const osView = { revision: 1, document, updatedAt: "2026-09-30T00:00:00.000Z" };
  const initialRead = Promise.withResolvers<void>();
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/os-view-state") {
      if (navigationMode && init?.method !== "PATCH") await initialRead.promise;
      return Response.json(osView);
    }
    if (pathname === "/api/apps") return Response.json({ apps: [] });
    if (pathname === "/api/system/info") return Response.json({ runtime: target });
    if (pathname.startsWith("/api/brain/")) return through(selected, url, init);
    if (pathname.startsWith("/api/")) return Response.json({});
    return new Response(null, { status: 404 });
  });
  const api = createApiClient({ baseUrl: "https://desktop.invalid", getRuntimeSlot: () => target.runtimeSlot, fetchFn: fetcher });
  useTabs.setState(useTabs.getInitialState(), true);
  useDesktopSurfaces.setState(useDesktopSurfaces.getInitialState(), true);
  useStudioShell.setState({ ...useStudioShell.getInitialState(), active: false, hydrated: true }, true);
  useDesktopStudioGate.setState({ shell: entry !== "studio-off-restore" });
  useNativeDesktopMode.setState({ ...useNativeDesktopMode.getInitialState(), mode: navigationMode ?? "desktop", hydrated: true }, true);
  useConnection.setState({ status: "signed-in", userId: OWNER, runtimeSlot: target.runtimeSlot, authGeneration: 7, api });
  const unbind = bindDesktopStudioHost();
  const unregisterBrain = registerElectron(studioHost.host);
  const unregisterLayout = registerNativeTabPathAdapter(studioNativeTabPathAdapter);
  try {
    const view = render(<DesktopViewHost overlayOpen={false} />);
    expect(view.container.querySelector("[data-native-desktop-shell]")).toBeTruthy();
    if (navigationMode) {
      await waitFor(() => expect(fetcher.mock.calls.some(([url]) => new URL(url).pathname === "/api/os-view-state")).toBe(true));
      fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
      const terminal = useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId);
      expect(terminal?.kind).toBe("terminals");
      await act(async () => initialRead.resolve());
      expect(useTabs.getState().activeTabId).toBe(terminal?.id);
      expect(useNativeDesktopMode.getState().mode).toBe(navigationMode);
      expect(useTabs.getState().tabs).toEqual([terminal]);
      fireEvent.click(await screen.findByRole("button", { name: "Minimize" }));
      await waitFor(() => {
        const saved = fetcher.mock.calls.find(([url, init]) => new URL(url).pathname === "/api/os-view-state" && init?.method === "PATCH");
        expect(saved).toBeDefined();
        const patch = JSON.parse(String(saved?.[1]?.body)).patch;
        expect(patch.apps).toContainEqual(savedBrain);
        expect(patch[navigationMode].windows).toContainEqual(navigationMode === "desktop" ? savedBounds : savedCanvasBounds);
      });
      return;
    }
    await waitFor(() => expect(useTabs.getState().tabs.some((tab) => tab.kind === "work")).toBe(true));
    if (entry === "capture" || entry === "off") act(() => runShortcutAction("brain.capture"));
    if (entry === "off" || entry.endsWith("-restore")) {
      expect(useTabs.getState().tabs.some((tab) => tab.studioRef?.kind === "builtin" && tab.studioRef.path === "__brain__")).toBe(false);
      expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.kind).toBe("work");
      expect(fetcher.mock.calls.some(([url]) => url.includes("/api/brain/"))).toBe(false);
      if (entry.endsWith("-restore")) {
        await waitFor(() => {
          const saved = fetcher.mock.calls.find(([url, init]) => new URL(url).pathname === "/api/os-view-state" && init?.method === "PATCH");
          expect(saved).toBeDefined();
          const patch = JSON.parse(String(saved?.[1]?.body)).patch;
          expect(patch.apps).toContainEqual(savedBrain);
          expect(patch.desktop.windows).toContainEqual(savedBounds);
        });
        nativeFlags.brain = true;
        act(() => useDesktopStudioGate.setState({ shell: true }));
        view.rerender(<DesktopViewHost overlayOpen={false} />);
        const restored = await screen.findByText(/^QA Laptop.* · synced/);
        expect(restored.closest(".ph-no-capture")).toBeTruthy();
        expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.kind).toBe("work");
      }
      return;
    }
    const brain = useTabs.getState().tabs.find((tab) => tab.studioRef?.kind === "builtin" && tab.studioRef.path === "__brain__");
    expect(brain).toBeDefined();
    if (entry === "restore") act(() => useTabs.getState().focusTab(brain!.id));
    const status = await screen.findByText(/^QA Laptop.* · synced/);
    expect(status.closest(".ph-no-capture")).toBeTruthy();
    if (entry === "capture") {
      expect(within(await screen.findByRole("dialog", { name: "Capture to Brain" })).getByRole("textbox", { name: "Capture text" })).toBeTruthy();
    } else {
      const vault = within(await screen.findByRole("tree", { name: "Vault" }));
      fireEvent.click(await vault.findByRole("treeitem", { name: /^Inbox/ }));
      fireEvent.click(await vault.findByRole("treeitem", { name: "Preview" }));
      expect(await screen.findByRole("heading", { name: "Laptop note" })).toBeTruthy();
    }
    const [request] = fetcher.mock.calls.filter(([url]) => url.includes("/api/brain/"));
    const headers = new Headers(request?.[1]?.headers);
    expect(parseChatExpectedTargetHeader(headers.get("x-matrix-expected-target") ?? undefined)).toEqual({ status: "present", target });
    expect(headers.get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey({ runtimeSlot: target.runtimeSlot, authGeneration: 7 }));
  } finally {
    initialRead.resolve();
    cleanup();
    unregisterLayout();
    unregisterBrain();
    unbind();
    useTabs.setState(useTabs.getInitialState(), true);
    useConnection.setState(useConnection.getInitialState(), true);
    window.operator = previousOperator;
    nativeFlags.brain = true;
    useDesktopStudioGate.setState({ shell: null });
  }
});
