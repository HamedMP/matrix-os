// @vitest-environment jsdom
// Outcome: every command with a shortcut is listed in both the ? sheet and Settings · Shortcuts.
// Fault detected: the two views drifting apart (a command in only one).
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { registerStudioCommand, ShortcutSheet, ShortcutsSettingsPage, studioCommands } from "@matrix-os/ui/studio";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); studioCommands.clear(); });

function titles(root: HTMLElement): string[] {
  return [...root.querySelectorAll(".st-menu-item-label, .st-settings-row > span:first-child")].map((el) => el.textContent ?? "");
}

describe("shortcut views share one registry", () => {
  it("lists the same commands in the sheet and the settings page", () => {
    registerStudioCommand({ id: "brain.capture", title: "Capture to Brain", group: "Brain", shortcut: "Mod+Shift+C", run: () => undefined });
    registerStudioCommand({ id: "no-key", title: "No shortcut here", group: "Misc", run: () => undefined });
    const sheet = render(<ShortcutSheet open onClose={() => undefined} isFlagOn={() => true} />);
    const inSheet = titles(sheet.baseElement as HTMLElement);
    cleanup();
    const page = render(<ShortcutsSettingsPage isFlagOn={() => true} />);
    const inPage = titles(page.container);
    expect(inSheet).toEqual(inPage);
    expect(inPage).toContain("Capture to Brain");
    expect(inPage).not.toContain("No shortcut here");
    expect(inPage).toEqual(expect.arrayContaining(["Switch place tab", "Switch session tab", "Go to computer", "Go to Space"]));
    expect(screen.getByRole("region", { name: "Brain" })).toBeInTheDocument();
  });

  // Fault: a palette command for a core Studio key (Toggle right panel) listed twice on the sheet.
  it("a registered command for a core Studio key is listed once", () => {
    registerStudioCommand({ id: "studio.right-panel", title: "Toggle right panel", group: "General", shortcut: "Mod+Alt+B", run: () => undefined });
    const page = render(<ShortcutsSettingsPage isFlagOn={() => true} />);
    expect(titles(page.container).filter((title) => title === "Toggle right panel")).toHaveLength(1);
  });

  // Figma 3b.12: one Kbd per key; off macOS, Ctrl+Meta reads "Ctrl Super", never "Ctrl Ctrl".
  it("draws one key per Kbd and names the Super key off macOS", () => {
    const sheet = render(<ShortcutSheet open onClose={() => undefined} isFlagOn={() => true} />);
    const row = [...sheet.baseElement.querySelectorAll(".st-shortcut-row")].find((el) => el.textContent?.startsWith("Switch to Desktop"))!;
    const keys = [...row.querySelectorAll(".st-kbd")].map((el) => el.textContent);
    expect(keys).toHaveLength(4);
    if (!/mac/i.test(navigator.platform)) expect(keys).toEqual(["Ctrl", "Super", "Shift", "1"]);
  });
});
