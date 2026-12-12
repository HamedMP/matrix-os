// @vitest-environment gateway-renderer
import React, { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore, type ComputerBinding } from "@matrix-os/ui/computers";
import { railItems, sidebarPanes, studioCommands, tabSurfaces, visibleEntries, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { registerBrainStudio as registerWeb } from "../../../shell/src/components/brain/brain-registrations";
import { registerBrainStudio as registerElectron } from "../../../desktop/src/renderer/src/features/brain/brain-registrations";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { useTabs } from "../../../desktop/src/renderer/src/stores/tabs";
import { openNativeTabFromOsViewPath, registerNativeTabPathAdapter } from "../../../desktop/src/renderer/src/features/desktop-shell/native-os-view-persistence";
import { studioNativeTabPathAdapter } from "../../../desktop/src/renderer/src/features/studio/studio-native-path-adapter";
import { useWindowManager } from "../../../shell/src/hooks/useWindowManager";
import { WebBrainComputerContext } from "../../../shell/src/components/brain/web-brain-computer-context";
import { createBrainHarness, OWNER, type BrainHarness } from "../../gateway/brain/brain-test-support.js";

vi.mock("next/dynamic", async () => ({ default: (await import("react")).lazy }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://ambient.invalid" }));
const webFactory = vi.hoisted(() => ({ bind: vi.fn() }));
vi.mock("../../../shell/src/components/settings/sections/WebComputerBindingProvider", async (load) => ({
  ...await load<object>(),
  useWebHostedComputerBindingFactory: () => webFactory.bind,
}));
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
  ambient = await createBrainHarness({ watchVault: false, installApps: false, env: { MATRIX_MACHINE_ID: primary.machineId, MATRIX_RUNTIME_SLOT: primary.runtimeSlot, MATRIX_COMPUTER_NAME: "Main computer" } });
  selected = await createBrainHarness({ watchVault: false, installApps: false, env: { MATRIX_MACHINE_ID: target.machineId, MATRIX_RUNTIME_SLOT: target.runtimeSlot, MATRIX_COMPUTER_NAME: "QA Laptop" } });
  for (const [harness, content] of [[ambient, mainText], [selected, laptopText]] as const) {
    expect((await harness.request("/notes", { method: "PUT", body: JSON.stringify({ path, content, baseEtag: null }) })).status).toBe(200);
  }
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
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

it("offers app opening only for search results on the Web document computer", async () => {
  const documentLifetime = new AbortController();
  const bind = (identity: typeof primary | typeof target, signal: AbortSignal, harness: BrainHarness): ComputerBinding => ({
    kind: "hosted", computerId: `computer:${identity.runtimeSlot}`, target: identity, signal, generation: 1,
    request: createBindingRequest({ target: identity, signal, transport: (url, init) => {
      if (url.startsWith("/api/brain/search?")) {
        return Promise.resolve(Response.json({
          query: "passport", durationMs: 1, searched: { app: 1 }, unavailable: [],
          groups: [{ type: "app", total: 1, results: [{ id: "passport", type: "app", title: `Passport on ${identity.runtimeSlot}`,
            path: null, appSlug: "notes", snippet: { text: "Passport record", highlights: [] }, occurredAt: "2026-12-08T01:00:00.000Z",
            source: { kind: "app", label: "Notes", computerName: identity.runtimeSlot } }] }],
        }));
      }
      return through(harness, url, init);
    } }),
  });
  const main = createComputerBindingStore({ status: "bound", binding: bind(primary, documentLifetime.signal, ambient) });
  webFactory.bind.mockImplementation(async (slot: string, signal: AbortSignal) => slot === target.runtimeSlot ? bind(target, signal, selected) : null);
  const unregister = registerWeb({ openTab: vi.fn(), openSettings: vi.fn() });
  const Surface = tabSurfaces.get("builtin:__brain__")!.component;
  const previous = useWindowManager.getState();
  const openWindow = vi.fn();
  useWindowManager.setState({ openWindow });
  const withinScope = (computerId?: string) => <ComputerBindingContext.Provider value={main}>
    <WebBrainComputerContext.Provider value={computerId}>
      <Suspense fallback={<div>Loading Brain</div>}><Surface active tabId="brain" tabRef={{ kind: "builtin", computerId: "local", path: "__brain__" }} /></Suspense>
    </WebBrainComputerContext.Provider>
  </ComputerBindingContext.Provider>;
  async function searchSameSlug(slot: string) {
    fireEvent.click(await screen.findByRole("button", { name: /^Search/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Search your brain" }), { target: { value: "passport" } });
    await screen.findAllByText(`Passport on ${slot}`);
  }
  try {
    const view = render(withinScope(`computer:${target.runtimeSlot}`));
    await searchSameSlug(target.runtimeSlot);
    const remoteAppAction = screen.queryByRole("button", { name: "Open in Notes" });
    if (remoteAppAction) fireEvent.click(remoteAppAction);
    expect(openWindow).not.toHaveBeenCalled();
    expect(remoteAppAction).toBeNull();
    view.rerender(withinScope());
    await searchSameSlug(primary.runtimeSlot);
    fireEvent.click(screen.getByRole("button", { name: "Open in Notes" }));
    expect(openWindow).toHaveBeenCalledExactlyOnceWith("Notes", "apps/notes/index.html", 0);
  } finally {
    await act(async () => { documentLifetime.abort(); cleanup(); });
    unregister();
    webFactory.bind.mockReset();
    useWindowManager.setState(previous);
  }
});
