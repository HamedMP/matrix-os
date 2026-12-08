// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MessageSquare } from "@desktop/renderer/src/lib/hugeicons";
import DesktopIconGrid from "@desktop/renderer/src/features/desktop-shell/DesktopIconGrid";

it("removes a Desktop icon from its context menu", async () => {
  const onRemove = vi.fn();
  render(
    <DesktopIconGrid
      destinations={[{
        id: "work",
        path: "__chat__",
        kind: "work",
        icon: MessageSquare,
        name: "Chat",
        open: vi.fn(),
      }]}
      placements={[{ path: "__chat__", x: 20, y: 20 }]}
      onMove={vi.fn()}
      onRemove={onRemove}
    />,
  );

  fireEvent.contextMenu(screen.getByRole("button", { name: "Chat" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove Chat from Desktop" }));

  expect(onRemove).toHaveBeenCalledWith("__chat__");
});

it("shows packaged artwork on the Desktop without adding a square tile", () => {
  render(
    <DesktopIconGrid
      destinations={[{
        id: "work", path: "__chat__", kind: "work", icon: MessageSquare,
        iconUrl: "/icons/chat.png", name: "Chat", open: vi.fn(),
      }]}
      placements={[{ path: "__chat__", x: 20, y: 20 }]}
      onMove={vi.fn()}
      onRemove={vi.fn()}
    />,
  );

  const tile = screen.getByRole("button", { name: "Chat" });
  expect(tile.querySelector("img")?.getAttribute("src")).toBe("/icons/chat.png");
  expect(tile.querySelector("img")?.className).toContain("object-contain");
  expect(tile.querySelector("[data-desktop-app-icon]")).toBeNull();
});

it("draws an icon on its own slot again after a short drag that changes nothing", () => {
  const destination = { id: "work", path: "__chat__", kind: "work" as const, icon: MessageSquare, name: "Chat", open: vi.fn() };
  const onMove = vi.fn();
  const placements = [{ path: "__chat__", x: 20, y: 20 }];
  const view = render(<DesktopIconGrid destinations={[destination]} placements={placements} onMove={onMove} onRemove={vi.fn()} />);
  const icon = view.getByRole("button", { name: "Chat" });
  const fire = (type: string, x: number, y: number) =>
    icon.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  fire("pointerdown", 100, 100); fire("pointermove", 112, 106); fire("pointerup", 112, 106);
  expect(onMove).toHaveBeenCalledWith("__chat__", 32, 26);
  // The owner keeps the same slot, so React has no new position to write.
  view.rerender(<DesktopIconGrid destinations={[destination]} placements={[...placements]} onMove={onMove} onRemove={vi.fn()} />);
  expect([icon.style.left, icon.style.top]).toEqual(["20px", "20px"]);
});
