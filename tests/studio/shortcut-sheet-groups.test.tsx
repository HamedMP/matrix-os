// @vitest-environment jsdom
// Figma 3b.12 (scored against 3552:1201, plan t1jb approved): the shortcut sheet shows Figma's groups in Figma's
// order (General, Attention, Tabs, Chat, Terminal panes, Computers), live-only groups after them (the view switch,
// Matrix agent, Brain), and only keys this host binds. A host lists keys it binds outside the registry (Electron's
// Settings ⌘, from its own catalog) where Figma puts them.
// Faults: groups in registration order, the view switch mixed into General, a bound key missing, an unbound key shown.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupShortcuts, shortcutEntries, ShortcutSheet, studioCommands, withHostShortcuts, type ShortcutEntry } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); studioCommands.clear(); });
// jsdom has no modal dialog support; the sheet is a Dialog.
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

const entry = (id: string, group: string): ShortcutEntry => ({ id, title: id, group, shortcut: "Mod+X" });

describe("3b.12 shortcut groups", () => {
  it("orders Figma's groups first and keeps live-only groups after them, in first-seen order", () => {
    const groups = groupShortcuts([entry("b", "Brain"), entry("s", "Terminal panes"), entry("v", "Views"), entry("t", "Tabs"),
      entry("g", "General"), entry("a", "Attention"), entry("c", "Computers"), entry("h", "Chat")]);
    expect(groups.map((group) => group.group)).toEqual(["General", "Attention", "Tabs", "Chat", "Terminal panes", "Computers", "Brain", "Views"]);
  });

  it("puts the view switch in its own group after Figma's, not in General", () => {
    const entries = shortcutEntries([], "", [], true, "mac");
    const general = entries.filter((e) => e.group === "General").map((e) => e.id);
    expect(general).not.toContain("studio.view-studio");
    expect(entries.find((e) => e.id === "studio.view-studio")?.group).toBe("Views");
  });

  it("places a host-bound key after the entry Figma puts it after", () => {
    const merged = withHostShortcuts(shortcutEntries([], "", [], true, "mac"), [{ id: "nav.settings", title: "Settings", group: "General", shortcut: "Mod+,", after: "studio.palette" }]);
    const general = merged.filter((e) => e.group === "General").map((e) => e.id);
    expect(general.slice(0, 2)).toEqual(["studio.palette", "nav.settings"]);
  });

  it("the sheet lists the host's Settings key in General, second, and none when the host doesn't bind it", () => {
    const { unmount } = render(<ShortcutSheet open onClose={vi.fn()} isFlagOn={() => true}
      hostShortcuts={[{ id: "nav.settings", title: "Settings", group: "General", shortcut: "Mod+,", after: "studio.palette" }]} />);
    const general = within(screen.getByRole("region", { name: "General" }));
    expect(general.getAllByText(/^(Command palette|Settings)$/).map((n) => n.textContent)).toEqual(["Command palette", "Settings"]);
    unmount();
    render(<ShortcutSheet open onClose={vi.fn()} isFlagOn={() => true} />);
    expect(within(screen.getByRole("region", { name: "General" })).queryByText("Settings")).toBeNull();
  });
});
