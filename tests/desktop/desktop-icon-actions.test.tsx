// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sonner = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("sonner", () => sonner);

import { useDesktopIconActions } from "@desktop/renderer/src/features/desktop-shell/use-desktop-icon-actions";
import DesktopBackgroundMenu from "@desktop/renderer/src/features/desktop-shell/DesktopBackgroundMenu";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import { resetDesktopIconsRuntime, useDesktopIcons } from "@desktop/renderer/src/stores/desktop-icons";
import { loadNativeOsViewState } from "@desktop/renderer/src/lib/os-view-state-client";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { createDefaultOsViewDocument } from "@matrix-os/contracts";

const VIEWPORT = { width: 1280, height: 640 };
const CHAT = { path: "__chat__", x: 20, y: 20 };
const FILES = { path: "__file-browser__", x: 20, y: 112 };

/** A client whose session-bound copy is itself, for tests that use one computer. */
function withSession<T extends object>(client: T): T & { forSession: () => T } {
  return Object.assign(client, { forSession: () => client });
}

async function setup(icons: Array<typeof CHAT>, patch = vi.fn(async () => ({ ok: true }))) {
  const api = withSession({ get: vi.fn(async () => ({ desktopIcons: icons })), patch });
  await useDesktopIcons.getState().load(api as never, icons);
  const { result } = renderHook(() => useDesktopIconActions({ api: api as never, viewport: VIEWPORT, shown: icons }));
  return { result, patch };
}

beforeEach(() => {
  resetDesktopIconsRuntime();
  useDesktopIcons.setState(useDesktopIcons.getInitialState(), true);
  sonner.toast.mockClear();
  sonner.toast.error.mockClear();
});
afterEach(cleanup);

it("saves a dropped icon once, on the nearest free slot", async () => {
  const { result, patch } = await setup([CHAT, FILES]);
  act(() => result.current.moveIcon("__chat__", 22, 150));
  await waitFor(() => expect(patch).toHaveBeenCalledOnce());
  expect(useDesktopIcons.getState().icons).toEqual([{ ...CHAT, y: 204 }, FILES]);
});

it("puts a dropped icon back on its own slot after a short drag", async () => {
  const { result, patch } = await setup([CHAT, FILES]);
  act(() => result.current.moveIcon("__chat__", 30, 24));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(useDesktopIcons.getState().icons).toEqual([CHAT, FILES]);
  expect(patch).not.toHaveBeenCalled();
});

it("keeps a move made while tidying was still saving when Undo is chosen", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  let saved!: () => void;
  const first = new Promise<{ ok: boolean }>((resolve) => { saved = () => resolve({ ok: true }); });
  const { result } = await setup(messy, vi.fn().mockImplementationOnce(() => first).mockResolvedValue({ ok: true }));
  let tidying!: Promise<void>;
  act(() => { tidying = result.current.tidyIcons(); });
  act(() => result.current.moveIcon("__chat__", 640, 300));
  const moved = useDesktopIcons.getState().icons[0]!;
  await act(async () => { saved(); await tidying; });
  await act(async () => { sonner.toast.mock.calls[0]![1].action.onClick(); });
  await waitFor(() => expect(useDesktopIcons.getState().icons).toEqual([moved, messy[1]]));
});

it("ignores icons whose app is missing when dropping and tidying", async () => {
  const gone = { path: "apps/gone/index.html", x: 20, y: 112 };
  const messy = [{ ...CHAT, x: 300, y: 300 }, gone, { ...FILES, x: 9, y: 210 }];
  const api = withSession({ get: vi.fn(async () => ({ desktopIcons: messy })), patch: vi.fn(async () => ({ ok: true })) });
  await useDesktopIcons.getState().load(api as never, messy);
  const shown = messy.filter((icon) => icon !== gone);
  const { result } = renderHook(() => useDesktopIconActions({ api: api as never, viewport: VIEWPORT, shown }));
  act(() => result.current.moveIcon("__chat__", 24, 110));
  expect(useDesktopIcons.getState().icons[0]).toEqual({ ...CHAT, x: 20, y: 112 });
  await act(async () => { await result.current.tidyIcons(); });
  const at = (path: string) => useDesktopIcons.getState().icons.find((icon) => icon.path === path);
  expect([at(CHAT.path), at(FILES.path), at(gone.path)]).toEqual([CHAT, FILES, gone]);
});

it("offers Undo after tidying, and says so when it could not be saved", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  const { result } = await setup(messy);
  await act(async () => { await result.current.tidyIcons(); });
  expect(useDesktopIcons.getState().icons).toEqual([CHAT, FILES]);
  expect(sonner.toast).toHaveBeenCalledWith("Icons tidied", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
  await act(async () => { sonner.toast.mock.calls[0]![1].action.onClick(); });
  await waitFor(() => expect(useDesktopIcons.getState().icons).toEqual(messy));

  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  resetDesktopIconsRuntime();
  const failing = await setup(messy, vi.fn(async () => { throw new Error("offline"); }));
  await act(async () => { await failing.result.current.tidyIcons(); });
  expect(sonner.toast.error).toHaveBeenCalledWith("Could not tidy icons. Try again.");
});

it("has Tidy up in the desktop's right-click menu", async () => {
  const onTidy = vi.fn();
  useConnection.setState({ api: { get: vi.fn(async () => ({})) } as never });
  render(<DesktopBackgroundMenu onTidy={onTidy}><div>Desktop</div></DesktopBackgroundMenu>);
  fireEvent.contextMenu(screen.getByText("Desktop"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Tidy up" }));
  expect(onTidy).toHaveBeenCalledOnce();
});

it("never undoes onto another computer after a switch", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  const { result, patch } = await setup(messy);
  await act(async () => { await result.current.tidyIcons(); });
  // The next computer happens to have the same icons at the same tidied places.
  advanceRuntimeGeneration();
  resetDesktopIconsRuntime();
  useDesktopIcons.setState({ icons: [CHAT, FILES], loaded: true });
  patch.mockClear();
  await act(async () => { sonner.toast.mock.calls[0]![1].action.onClick(); await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(useDesktopIcons.getState().icons).toEqual([CHAT, FILES]);
  expect(patch).not.toHaveBeenCalled();
});

it("says nothing about a tidy whose computer was switched away while it saved", async () => {
  let saved!: () => void;
  const first = new Promise<{ ok: boolean }>((resolve) => { saved = () => resolve({ ok: true }); });
  const { result } = await setup([{ ...CHAT, x: 33 }], vi.fn(() => first));
  let tidying!: Promise<void>;
  act(() => { tidying = result.current.tidyIcons(); });
  advanceRuntimeGeneration();
  await act(async () => { saved(); await tidying; });
  expect(sonner.toast).not.toHaveBeenCalled();
  expect(sonner.toast.error).not.toHaveBeenCalled();
});

it("keeps every Tidy and Undo request on the computer that was showing when Tidy was chosen", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  useConnection.setState({ authGeneration: 4, runtimeSlot: "pr-11" });
  // Requests the trusted core would send to whichever computer is selected when they go out.
  const unbound = { get: vi.fn(async () => ({ desktopIcons: messy })), patch: vi.fn(async () => ({ ok: true })) };
  let saved!: () => void;
  const first = new Promise<{ ok: boolean }>((resolve) => { saved = () => resolve({ ok: true }); });
  const bound = { get: vi.fn(async () => ({ desktopIcons: messy })), patch: vi.fn().mockImplementationOnce(() => first).mockResolvedValue({ ok: true }) };
  const api = { ...unbound, forSession: vi.fn(() => bound) };
  await useDesktopIcons.getState().load(unbound as never, messy);
  unbound.get.mockClear();
  const { result } = renderHook(() => useDesktopIconActions({ api: api as never, viewport: VIEWPORT, shown: messy }));
  let tidying!: Promise<void>;
  act(() => { tidying = result.current.tidyIcons(); });
  // The selection changes while the save is still on its way; the save must not follow it.
  useConnection.setState({ authGeneration: 4, runtimeSlot: "pr-12" });
  await act(async () => { saved(); await tidying; });
  useConnection.setState({ authGeneration: 4, runtimeSlot: "pr-11" });
  await act(async () => { sonner.toast.mock.calls[0]![1].action.onClick(); });
  await waitFor(() => expect(bound.patch).toHaveBeenCalledTimes(2));
  expect(api.forSession).toHaveBeenCalledWith({ authGeneration: 4, runtimeSlot: "pr-11" });
  expect(api.forSession).not.toHaveBeenCalledWith(expect.objectContaining({ runtimeSlot: "pr-12" }));
  expect(unbound.patch).not.toHaveBeenCalled();
  expect(unbound.get).not.toHaveBeenCalled();
});

it("saves Tidy's positions on a computer whose saved state is past its first revision", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  const document = createDefaultOsViewDocument();
  document.desktop.icons = messy;
  const server = { revision: 5, document, updatedAt: new Date(0).toISOString() };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  // A gateway that refuses a write based on an old revision, as /api/os-view-state does.
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") return reply(200, server);
    const body = JSON.parse(String(init.body)) as { baseRevision: number; patch: { desktop?: { icons?: typeof messy } } };
    if (body.baseRevision !== server.revision) return reply(409, { error: "os_view_state_conflict", latestRevision: server.revision });
    if (body.patch.desktop?.icons) server.document.desktop.icons = body.patch.desktop.icons;
    server.revision += 1;
    return reply(200, server);
  });
  const api = createApiClient({ baseUrl: "https://app.test", getRuntimeSlot: () => "primary", fetchFn });
  await loadNativeOsViewState(api);
  await useDesktopIcons.getState().load(api, messy);
  const { result } = renderHook(() => useDesktopIconActions({ api, viewport: VIEWPORT, shown: messy }));
  await act(async () => { await result.current.tidyIcons(); });
  expect(server.document.desktop.icons).toEqual([CHAT, FILES]);
  // Tidy's write was based on the loaded revision: no conflict was needed to save it.
  expect(fetchMethods(fetchFn)).toEqual(["GET", "GET", "PATCH"]);
});

function fetchMethods(fetchFn: ReturnType<typeof vi.fn>): string[] {
  return fetchFn.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method ?? "GET");
}
