// @vitest-environment jsdom
// Figma L7.1 (3184:125248): the tab-strip + opens one New… menu (start work, make things, files) instead of
// silently opening a terminal. Items come from the host (chat, terminal, project) plus owners' registered
// create actions, hidden when their flag is off. Fault caught: a + that skips the menu, or flagged-off items shown.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { FileText, Rabbit } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBar, useNewMenuSections, type TabView } from "@matrix-os/ui/studio";
import { createActions, registerCreateAction } from "../../packages/ui/src/studio/registry/registries.js";

afterEach(() => { cleanup(); createActions.clear(); });

const tabs: TabView[] = [{ id: "a", title: "Terminal", kind: "terminal", computer: { name: "Main computer", kind: "matrix", connection: "connected" } }];

describe("New… menu (L7.1)", () => {
  it("exposes the actual New chat action inside the menu opened by the tab strip", async () => {
    const newChat = vi.fn();
    const { result } = renderHook(() => useNewMenuSections({
      isFlagOn: () => true,
      newChat: { run: newChat, shortcut: "Alt+Shift+N" },
      newTerminal: { run: vi.fn() },
    }));
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} newMenu={result.current} />);
    const opener = screen.getByTestId("studio-new-menu");
    expect(screen.queryByTestId("studio-new-chat")).toBeNull();
    fireEvent.keyDown(opener, { key: "ArrowDown" });
    const menu = await waitFor(() => {
      const portal = document.getElementById(opener.getAttribute("aria-controls") ?? "");
      expect(portal).toHaveAttribute("role", "menu");
      return portal!;
    });
    const action = within(menu).getByTestId("studio-new-chat");
    expect(action).toHaveAttribute("role", "menuitem");
    expect(action).toBeVisible();
    await act(async () => { fireEvent.click(action); });
    expect(newChat).toHaveBeenCalledOnce();
  });

  it("groups host actions and registered create actions, hiding flagged-off ones", () => {
    registerCreateAction({ id: "rabbits.new", label: "New rabbit", icon: Rabbit, run: vi.fn(), flag: "rabbits" });
    registerCreateAction({ id: "docs.new", label: "New doc", icon: FileText, run: vi.fn(), group: "file", flag: "docs" });
    const { result } = renderHook(() => useNewMenuSections({
      isFlagOn: (flag) => flag === "rabbits",
      newChat: { run: vi.fn(), shortcut: "Alt+Shift+N" },
      newTerminal: { run: vi.fn(), shortcut: "Alt+Shift+T" },
      newFolder: { run: vi.fn() },
      openFolder: { fromGitUrl: { run: vi.fn() } },
    }));
    expect(result.current.map((section) => section.items.map((item) => item.label))).toEqual([
      ["New chat", "New terminal"],
      ["New folder", "Clone from a Git URL…", "New rabbit"],
    ]);
    expect(result.current[0]!.items[1]!.shortcut).toBe("Alt+Shift+T");
  });

  // Hamed 14:4x (projects are folders; t14m's New… menu): "New project" is gone; New folder opens the inline row and
  // Open folder… holds Choose a folder… (only with a host picker) and From a Git URL. Without a picker, ui-review: the
  // submenu flattens to one "Clone from a Git URL…" entry (same id, so a computer's "+" still scopes it), because
  // "Open folder… ›" promises a local folder picker. Faults: New project still offered; Choose a folder… shown with
  // nothing to run it; "Open folder…" offered with no picker; two "New folder" items once Files registers its own.
  it("New folder and Open folder… replace New project; Choose a folder… needs a host picker; Files' New folder is not doubled", () => {
    registerCreateAction({ id: "files.new-folder", label: "New folder", icon: FileText, run: vi.fn(), group: "file" });
    const newFolder = vi.fn();
    const choose = vi.fn();
    const fromGitUrl = vi.fn();
    const { result, rerender } = renderHook(({ withPicker }) => useNewMenuSections({
      isFlagOn: () => true,
      newFolder: { run: newFolder },
      openFolder: { ...(withPicker ? { choose: { run: choose } } : {}), fromGitUrl: { run: fromGitUrl } },
    }), { initialProps: { withPicker: false } });
    const items = () => result.current.flatMap((section) => section.items);
    expect(items().map((item) => item.label)).toEqual(["New folder", "Clone from a Git URL…"]);
    expect(items().some((item) => item.id === "new-project")).toBe(false);
    const clone = items().find((item) => item.id === "open-folder-git-url")!;
    expect(clone.children).toBeUndefined();
    clone.onSelect();
    expect(fromGitUrl).toHaveBeenCalledOnce();
    rerender({ withPicker: true });
    expect(items().map((item) => item.label)).toEqual(["New folder", "Open folder…"]);
    expect(items().find((item) => item.id === "open-folder")!.children?.map((child) => child.label)).toEqual(["Choose a folder…", "From a Git URL"]);
    items().find((item) => item.id === "new-folder")!.onSelect();
    expect(newFolder).toHaveBeenCalledOnce();
    // Without the host's inline New folder, Files' own entry stays.
    const plain = renderHook(() => useNewMenuSections({ isFlagOn: () => true }));
    expect(plain.result.current.flatMap((section) => section.items).map((item) => item.id)).toEqual(["files.new-folder"]);
  });

  // Hamed (13:0x): New agent session ⌘⇧N and New folder ⌘⌥N show their keys in the New… menu, in the form this
  // platform binds (the Herdr form off macOS: Ctrl+Alt+Shift+N, Ctrl+Alt+N). Fault: a registered action's key
  // missing from the menu, or shown as Ctrl+Shift+N (the browser's private window on Web).
  it("a registered create action shows its key in this platform's form", () => {
    registerCreateAction({ id: "new-agent-session", label: "New agent session", icon: Rabbit, run: vi.fn(), shortcut: "Mod+Shift+N" });
    registerCreateAction({ id: "files.new-folder", label: "New folder", icon: FileText, run: vi.fn(), group: "file", shortcut: "Mod+Alt+N" });
    const { result } = renderHook(() => useNewMenuSections({ isFlagOn: () => true }));
    const items = result.current.flatMap((section) => section.items);
    const mac = /mac/i.test(navigator.platform);
    expect(items.find((item) => item.id === "new-agent-session")?.shortcut).toBe(mac ? "Mod+Shift+N" : "Ctrl+Alt+Shift+N");
    expect(items.find((item) => item.id === "files.new-folder")?.shortcut).toBe(mac ? "Mod+Alt+N" : "Ctrl+Alt+N");
  });

  // Figma L7.1 (WS-4): New agent session is in the first group, after New terminal, registered by its owner (no host
  // wiring). Fault: a registered start action landing under New project, or above the host's chat/terminal.
  it("a registered start action shows in the first group after the host's New chat and New terminal", () => {
    registerCreateAction({ id: "new-agent-session", label: "New agent session", icon: Rabbit, run: vi.fn(), group: "start", shortcut: "Mod+Shift+N" });
    registerCreateAction({ id: "rabbits.new", label: "New rabbit", icon: Rabbit, run: vi.fn() });
    const { result } = renderHook(() => useNewMenuSections({
      isFlagOn: () => true,
      newChat: { run: vi.fn() },
      newTerminal: { run: vi.fn() },
      newFolder: { run: vi.fn() },
    }));
    expect(result.current.map((section) => section.items.map((item) => item.label))).toEqual([
      ["New chat", "New terminal", "New agent session"],
      ["New folder", "New rabbit"],
    ]);
  });

  it("+ opens the menu and an item runs its action; without a menu + still runs onNew", async () => {
    const newTerminal = vi.fn();
    const onNew = vi.fn();
    const sections = [{ id: "start", items: [{ id: "new-terminal", label: "New terminal", onSelect: newTerminal }] }];
    const { rerender } = render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} onNew={onNew} newMenu={sections} />);
    const plus = screen.getByRole("button", { name: "New…" });
    expect(plus).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.keyDown(plus, { key: "ArrowDown" });
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" })); });
    expect(newTerminal).toHaveBeenCalledTimes(1);
    expect(onNew).not.toHaveBeenCalled();

    rerender(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} onNew={onNew} />);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});
