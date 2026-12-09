// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopContextMenu, buildAppMenuItems, DESKTOP_MENU_SHORTCUTS } from "../../packages/ui/src/desktop";
import { buildFileMenuItems } from "../../packages/ui/src/files/file-menu-model";

/**
 * Copy pass (visual-copy-studio-shell.md, Cmd glyphs on Linux): Desktop and Files menus showed
 * Mac glyphs (⌘⇧N, ⌘⌫) on every platform. Shortcuts are stored as tokens and shown per platform.
 */
function setPlatform(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
}

function openMenu() {
  const noop = () => undefined;
  render(
    <DesktopContextMenu items={buildAppMenuItems("Notes", { open: noop, openInNewWindow: noop, fullScreen: noop, rename: noop, getInfo: noop, remove: noop })} label="Notes">
      <div>Notes icon</div>
    </DesktopContextMenu>,
  );
  fireEvent.contextMenu(screen.getByText("Notes icon"));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Desktop and Files menu shortcuts", () => {
  it("stores shortcuts as platform-neutral tokens", () => {
    expect(DESKTOP_MENU_SHORTCUTS).toMatchObject({ openInNewWindow: "Mod+Alt+N", newFolder: "Mod+Shift+N", getInfo: "Mod+I" });
    for (const value of Object.values(DESKTOP_MENU_SHORTCUTS)) expect(value).not.toMatch(/[⌘⇧⌥⌫]/);
    const noop = () => undefined;
    const trash = buildFileMenuItems({ trash: noop } as never).find((item) => item.kind === "action" && item.id === "trash");
    expect(trash).toMatchObject({ shortcut: "Mod+Backspace" });
  });

  it("shows Ctrl, Alt and Shift on Linux", async () => {
    setPlatform("Linux x86_64");
    openMenu();
    const item = await screen.findByRole("menuitem", { name: /Open in new window/ });
    expect(item.textContent).toContain("Ctrl+Alt+N");
    expect(item.textContent).not.toContain("⌘");
  });

  it("keeps the Mac glyphs on macOS", async () => {
    setPlatform("MacIntel");
    openMenu();
    const item = await screen.findByRole("menuitem", { name: /Open in new window/ });
    expect(item.textContent).toContain("⌘⌥N");
  });
});
