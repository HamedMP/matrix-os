// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sonner = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("sonner", () => sonner);

import { useDesktopIconActions } from "@desktop/renderer/src/features/desktop-shell/use-desktop-icon-actions";
import DesktopBackgroundMenu from "@desktop/renderer/src/features/desktop-shell/DesktopBackgroundMenu";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { resetDesktopIconsRuntime, useDesktopIcons } from "@desktop/renderer/src/stores/desktop-icons";

const VIEWPORT = { width: 1280, height: 640 };
const CHAT = { path: "__chat__", x: 20, y: 20 };
const FILES = { path: "__file-browser__", x: 20, y: 112 };

async function setup(icons: Array<typeof CHAT>, patch = vi.fn(async () => ({ ok: true }))) {
  const api = { get: vi.fn(async () => ({ desktopIcons: icons })), patch };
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
  const { result } = await setup([CHAT, FILES]);
  act(() => result.current.moveIcon("__chat__", 30, 24));
  expect(useDesktopIcons.getState().icons).toEqual([CHAT, FILES]);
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
