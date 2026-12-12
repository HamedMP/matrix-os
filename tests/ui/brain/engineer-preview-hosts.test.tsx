// @vitest-environment gateway-renderer
import React, { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import { railItems, sidebarPanes, studioCommands, tabSurfaces, visibleEntries, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { registerBrainStudio as registerWeb } from "../../../shell/src/components/brain/brain-registrations";
import { registerBrainStudio as registerElectron } from "../../../desktop/src/renderer/src/features/brain/brain-registrations";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { createBrainHarness, OWNER, type BrainHarness } from "../../gateway/brain/brain-test-support.js";

vi.mock("next/dynamic", async () => ({ default: (await import("react")).lazy }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://ambient.invalid" }));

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
