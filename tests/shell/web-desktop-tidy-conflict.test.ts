// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultOsViewDocument, type OsViewDesktopIcon } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";
import { loadWebOsViewState, resetWebOsViewStateClientForTests } from "@/lib/os-view-state-client";
import { resetWebDesktopIconsRuntime, useDesktopConfigStore } from "@/stores/desktop-config";

const CHAT = { path: "__chat__", x: 20, y: 20 };
const FILES = { path: "__file-browser__", x: 20, y: 112 };
const NOTES = { path: "apps/notes/index.html", x: 200, y: 300 };
const VIEWPORT = { width: 1280, height: 640 };

/** A gateway that keeps one OS-view document and refuses a write based on an old revision. */
function gateway(icons: OsViewDesktopIcon[]) {
  const document = createDefaultOsViewDocument();
  document.desktop.icons = icons;
  const server = { revision: 2, document, updatedAt: new Date(0).toISOString() };
  const beforeNextWrite: Array<() => void> = [];
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => structuredClone(body) });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") return json(server);
    beforeNextWrite.shift()?.();
    const { baseRevision, patch } = JSON.parse(String(init.body));
    if (baseRevision !== server.revision) return { ok: false, status: 409 };
    if (patch.desktop?.icons) server.document.desktop.icons = patch.desktop.icons;
    server.revision += 1;
    return json(server);
  }));
  return {
    icons: () => server.document.desktop.icons,
    /** Another client saves this change just before our next write arrives. */
    otherClientFirst: (change: (icons: OsViewDesktopIcon[]) => OsViewDesktopIcon[]) => beforeNextWrite.push(() => {
      server.document.desktop.icons = change(server.document.desktop.icons);
      server.revision += 1;
    }),
  };
}

beforeEach(() => {
  resetWebOsViewStateClientForTests();
  resetWebDesktopIconsRuntime();
});
afterEach(() => vi.unstubAllGlobals());

it("keeps a shortcut another client added while Tidy was saving when Undo is chosen", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  const server = gateway(messy);
  await loadWebOsViewState(getGatewayUrl());
  useDesktopConfigStore.getState().setDesktopIcons(messy);
  server.otherClientFirst((icons) => [...icons, NOTES]);

  const tidied = await useDesktopConfigStore.getState().tidyDesktopIcons(VIEWPORT, new Set([CHAT.path, FILES.path]));
  expect(tidied).not.toBeNull();
  expect(server.icons()).toEqual([CHAT, FILES, NOTES]);

  await expect(useDesktopConfigStore.getState().restoreDesktopIcons(tidied!.previous, tidied!.tidied)).resolves.toBe(true);
  expect(server.icons()).toEqual([...messy, NOTES]);
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual([...messy, NOTES]);
});

it("keeps a move made while a rebased Tidy was still saving, and the other client's shortcut", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  const server = gateway(messy);
  await loadWebOsViewState(getGatewayUrl());
  useDesktopConfigStore.getState().setDesktopIcons(messy);
  server.otherClientFirst((icons) => [...icons, NOTES]);

  const tidying = useDesktopConfigStore.getState().tidyDesktopIcons(VIEWPORT, new Set([CHAT.path, FILES.path]));
  useDesktopConfigStore.getState().moveDesktopIcon(CHAT.path, 640, 300);
  expect(await tidying).not.toBeNull();
  await vi.waitFor(() => expect(server.icons()).toEqual([{ ...CHAT, x: 640, y: 300 }, FILES, NOTES]));
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual([{ ...CHAT, x: 640, y: 300 }, FILES, NOTES]);
});
