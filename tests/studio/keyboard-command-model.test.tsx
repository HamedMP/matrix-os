// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveShortcuts } from "@matrix-os/contracts/keyboard-shortcuts";
import { ShortcutSheet, registerStudioCommand, useStudioChordKeys } from "@matrix-os/ui/studio";

const commands = [
  ["studio.palette", "Command palette", "Meta+K", "Meta+K"],
  ["studio.tab-n", "Go to tab 1–9", "Meta+1", "Alt+Shift+1"],
  ["studio.tab-close", "Close view", "Meta+W", "Alt+Shift+W"],
  ["terminal.end", "End terminal", "Meta+Alt+W", "Meta+Alt+W"],
  ["studio.tab-next", "Next tab", "Meta+Shift+]", "Alt+Shift+]"],
  ["studio.tab-previous", "Previous tab", "Meta+Shift+[", "Alt+Shift+["],
  ["studio.next-needing-you", "Next item that needs you", "Meta+Shift+J", "Meta+Shift+J"],
  ["studio.new-terminal", "New terminal", "Meta+T", "Alt+Shift+T"],
  ["tabs.new-chat", "New chat", "Meta+N", "Alt+Shift+N"],
  ["agents.new-session", "New agent session", "Meta+Shift+N", "Alt+Ctrl+Shift+N"],
  ["files.new-folder", "New folder", "Meta+Alt+N", "Meta+Alt+N"],
  ["terminal.split-right", "Split right", "Meta+\\", "Meta+\\"],
  ["terminal.focus", "Move pane focus", "Meta+Alt+ArrowLeft", "Meta+Alt+ArrowLeft"],
  ["terminal.rename", "Rename terminal", "F2", "F2"],
] as const;

const codes: Record<string, string> = { "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash" };
function press(shortcut: string, repeat = false): boolean {
  const tokens = shortcut.split("+");
  const key = tokens.pop()!;
  const code = codes[key] ?? (/^[A-Z]$/.test(key) ? `Key${key}` : /^\d$/.test(key) ? `Digit${key}` : key);
  return fireEvent.keyDown(document.body, {
    key, code, metaKey: tokens.includes("Meta"), altKey: tokens.includes("Alt"),
    ctrlKey: tokens.includes("Ctrl"), shiftKey: tokens.includes("Shift"), repeat,
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("uses the registered command for every shown Studio binding on both hosts", () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const effects = vi.fn<(id: string, argument?: string | number) => void>();
  const releases = commands.map(([id, title]) => registerStudioCommand({ id, title, group: "Tabs", run: (input) => effects(id, input) }));
  function Host({ host }: { host: "web" | "electron" }) {
    useStudioChordKeys({
      host, isFlagOn: () => true, sidebar: () => undefined, rightPanel: () => undefined, view: () => undefined,
    });
    return <ShortcutSheet host={host} open onClose={() => undefined} isFlagOn={() => true} />;
  }
  try {
    for (const host of ["web", "electron"] as const) {
      const view = render(<Host host={host} />);
      const openSheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
      const sheet = within(openSheet);
      for (const [, title] of commands) expect(sheet.getByText(title, { exact: true })).toBeVisible();
      // The visible sheet itself owns inputs. Close it before driving application commands.
      openSheet.removeAttribute("open");
      for (const [id, , desktop, browser] of commands) {
        effects.mockClear();
        const key = host === "web" ? browser : desktop;
        expect(press(key)).toBe(false);
        expect(effects).toHaveBeenCalledOnce();
        expect(effects.mock.calls[0]?.[0]).toBe(id);
        expect(press(key, true)).toBe(false);
        expect(effects).toHaveBeenCalledOnce();
      }
      effects.mockClear();
      for (let digit = 1; digit <= 9; digit += 1) press(host === "web" ? `Alt+Shift+${digit}` : `Meta+${digit}`);
      expect(effects.mock.calls).toEqual(Array.from({ length: 9 }, (_, i) => ["studio.tab-n", i + 1]));
      effects.mockClear();
      for (const direction of ["Left", "Right", "Up", "Down"]) press("Meta+Alt+Arrow" + direction);
      expect(effects.mock.calls).toEqual(["left", "right", "up", "down"].map((direction) => ["terminal.focus", direction]));
      if (host === "electron") {
        effects.mockClear();
        press("Ctrl+Tab");
        press("Ctrl+Shift+Tab");
        expect(effects.mock.calls).toEqual([["studio.tab-next", undefined], ["studio.tab-previous", undefined]]);
      }
      if (host === "web") {
        effects.mockClear();
        for (const reserved of ["Meta+T", "Meta+N", "Meta+W", "Meta+1", "Ctrl+Tab"]) expect(press(reserved)).toBe(true);
        expect(effects).not.toHaveBeenCalled();
      }
      view.unmount();
    }
  } finally { releases.forEach((release) => release()); }
});


it("shows the configured native chords and omits disabled keys from the sheet", () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const nativeBindings = resolveShortcuts(null, "mac");
  nativeBindings["tabs.new-context"] = ["Cmd+Alt+Y"];
  nativeBindings["tabs.close"] = [];
  const releases = commands.map(([id, title]) => registerStudioCommand({ id, title, group: "Tabs", run: () => undefined }));
  try {
    render(<ShortcutSheet host="electron" open onClose={() => undefined} isFlagOn={() => true} nativeBindings={nativeBindings} />);
    const sheet = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
    const chat = sheet.getByText("New chat").closest(".st-shortcut-row")!;
    expect(within(chat as HTMLElement).getByText("Y")).toBeVisible();
    expect(sheet.queryByText("Close view")).toBeNull();
    const next = sheet.getByText("Next tab").closest(".st-shortcut-row")!;
    expect(within(next as HTMLElement).getByText("Tab")).toBeVisible();
  } finally { releases.forEach((release) => release()); }
});

it.each(["web", "electron"] as const)("shows pane keys on %s before a terminal view mounts", (host) => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  render(<ShortcutSheet host={host} open onClose={() => undefined} isFlagOn={() => true} />);
  const sheet = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
  for (const title of ["Split right", "Move pane focus", "Rename terminal"]) {
    expect(sheet.getByText(title, { exact: true })).toBeVisible();
  }
});
