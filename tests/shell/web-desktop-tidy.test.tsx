// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock("@/lib/os-view-state-client", async (original) => ({
  ...(await original<typeof import("@/lib/os-view-state-client")>()),
  patchWebOsViewState: client.patch,
}));

import { WebDesktopSurface } from "@/components/desktop/WebDesktopSurface";
import { resetWebDesktopIconsRuntime, useDesktopConfigStore } from "@/stores/desktop-config";

const apps = [{ name: "Chat", path: "__chat__" }, { name: "Files", path: "__file-browser__" }];
const CHAT = { path: "__chat__", x: 20, y: 20 };
const FILES = { path: "__file-browser__", x: 20, y: 112 };

function Surface() {
  const icons = useDesktopConfigStore((state) => state.desktopIcons);
  const move = useDesktopConfigStore((state) => state.moveDesktopIcon);
  const remove = useDesktopConfigStore((state) => state.removeDesktopIcon);
  return <WebDesktopSurface apps={apps} windows={[]} fullscreenWindowId={null} launcherOpen={false} desktopIcons={icons}
    onMoveDesktopIcon={move} onRemoveDesktopIcon={remove} onOpenApp={vi.fn()} onOpenLauncher={vi.fn()} onOpenSettings={vi.fn()}
    onActivateWindow={vi.fn()} onCloseWindow={vi.fn()} onShowDesktop={vi.fn()} onToggleFullscreen={vi.fn()} />;
}

function drag(name: string, dx: number, dy: number) {
  const icon = screen.getByRole("button", { name });
  // jsdom has no PointerEvent coordinates; mouse events carry them.
  const fire = (type: string, x: number, y: number) =>
    icon.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  act(() => { fire("pointerdown", 100, 100); fire("pointermove", 100 + dx, 100 + dy); fire("pointerup", 100 + dx, 100 + dy); });
}

async function tidy() {
  // Tidy up lives on the Desktop background menu (Figma 35.3), shared with Electron Desktop.
  fireEvent.contextMenu(screen.getByRole("navigation", { name: "Desktop apps" }));
  await screen.findByRole("menu");
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
  expect(items).toEqual(["Tidy up", "Change background…"]);
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Tidy up" })); });
}

beforeEach(() => {
  resetWebDesktopIconsRuntime();
  client.patch.mockReset();
  client.patch.mockResolvedValue(undefined);
});
afterEach(cleanup);

it("saves a dropped icon once on the nearest free slot, and ignores a tiny movement", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  drag("Chat", 1, 1);
  expect(client.patch).not.toHaveBeenCalled();
  drag("Chat", 2, 130);
  await waitFor(() => expect(client.patch).toHaveBeenCalledOnce());
  // The 38px header offset is drawn, never saved.
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual([{ ...CHAT, y: 204 }, FILES]);
});

it("tidies from an icon's menu with one save, and undoes it", async () => {
  const messy = [{ ...CHAT, x: 33 }, { ...FILES, x: 9, y: 150 }];
  useDesktopConfigStore.getState().setDesktopIcons(messy);
  render(<Surface />);
  await tidy();
  expect(client.patch).toHaveBeenCalledOnce();
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual([CHAT, FILES]);
  expect(screen.getByRole("status").textContent).toContain("Icons tidied");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); });
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual(messy);
  expect(screen.queryByRole("status")).toBeNull();
});

it("puts the icons back and says so when tidying cannot be saved", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  client.patch.mockRejectedValue(new Error("offline"));
  const messy = [{ ...CHAT, x: 33 }];
  useDesktopConfigStore.getState().setDesktopIcons(messy);
  render(<Surface />);
  await tidy();
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual(messy);
  expect(screen.getByRole("alert").textContent).toContain("Could not tidy icons. Try again.");
});

it("draws an icon on its own slot again after a short drag, and saves nothing", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  drag("Chat", 12, 6);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const icon = screen.getByRole("button", { name: "Chat" });
  expect([icon.style.left, icon.style.top]).toEqual(["20px", "58px"]);
  expect(client.patch).not.toHaveBeenCalled();
});

it("ignores icons whose app is missing when dropping and tidying", async () => {
  const gone = { path: "apps/gone/index.html", x: 20, y: 112 };
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, gone, { ...FILES, x: 9, y: 210 }]);
  render(<Surface />);
  drag("Chat", 2, 92);
  const at = (path: string) => useDesktopConfigStore.getState().desktopIcons?.find((icon) => icon.path === path);
  expect(at(CHAT.path)).toEqual({ ...CHAT, y: 112 });
  await tidy();
  expect([at(CHAT.path), at(FILES.path), at(gone.path)]).toEqual([CHAT, FILES, gone]);
});

it("never undoes onto another computer", async () => {
  const before = window.location.href;
  useDesktopConfigStore.getState().setDesktopIcons([{ ...CHAT, x: 33 }]);
  render(<Surface />);
  await tidy();
  client.patch.mockClear();
  try {
    window.history.replaceState({}, "", "/vm/other-computer");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); });
    expect(client.patch).not.toHaveBeenCalled();
    expect(useDesktopConfigStore.getState().desktopIcons).toEqual([CHAT]);
  } finally { window.history.replaceState({}, "", before); }
});

/** Sends moves the way a browser does: to the icon only while it holds the pointer, else to the page. */
function outrun(name: string, end: "pointerup" | "pointercancel") {
  const icon = screen.getByRole("button", { name });
  let held = false;
  icon.setPointerCapture = () => { held = true; };
  const fire = (target: EventTarget, type: string, x: number, y: number) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  act(() => {
    fire(icon, "pointerdown", 100, 100);
    fire(held ? icon : document.body, "pointermove", 102, 230);
    fire(held ? icon : document.body, end, 102, 230);
  });
  return icon;
}

it("drops an icon on the grid when the pointer moves faster than the icon", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  outrun("Chat", "pointerup");
  await waitFor(() => expect(client.patch).toHaveBeenCalledOnce());
  expect(useDesktopConfigStore.getState().desktopIcons).toEqual([{ ...CHAT, y: 204 }, FILES]);
});

it("puts an icon back, unsaved, when the drag is cancelled", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  const icon = outrun("Chat", "pointercancel");
  expect([icon.style.left, icon.style.top]).toEqual(["20px", "58px"]);
  // The drag is over: a later pointer passing by must not move the icon.
  act(() => { icon.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 300 })); });
  expect([icon.style.left, icon.style.top]).toEqual(["20px", "58px"]);
  expect(client.patch).not.toHaveBeenCalled();
});

it("closes the icon menu on Escape and on a press elsewhere", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Chat" }));
  fireEvent.pointerDown(await screen.findByRole("menuitem", { name: "Open" }));
  expect(screen.getByRole("menu")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.contextMenu(screen.getByRole("button", { name: "Chat" }));
  await screen.findByRole("menu");
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

it("shows one icon menu at a time", async () => {
  useDesktopConfigStore.getState().setDesktopIcons([CHAT, FILES]);
  render(<Surface />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Chat" }));
  await screen.findByRole("menu");
  fireEvent.pointerDown(screen.getByRole("button", { name: "Files" }), { button: 2 });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Files" }));
  await screen.findByRole("menuitem", { name: "Remove Files from Desktop" });
  await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(1));
});
