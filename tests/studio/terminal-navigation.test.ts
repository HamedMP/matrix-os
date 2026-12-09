// Herdr keymap (spec 2706 "Shortcuts (macOS)"): Cmd+] / Cmd+[ move to the next / previous terminal in sidebar
// order (Ctrl+Shift+] / [ elsewhere), and they work while a terminal has focus.
// Faults detected: wrong order across computers, chats counted as terminals, a modified key (⌘⌥]) stolen.
import { describe, expect, it } from "vitest";
import { adjacentTerminalRow, terminalNavigationStep } from "../../packages/ui/src/studio/model/terminal-navigation";
import { buildSessionTree, type TreeComputer } from "../../packages/ui/src/studio/model/session-tree";

const computer = (id: string, titles: string[]): TreeComputer => ({
  id, label: id, kind: "matrix", connection: "connected",
  projects: [{ id: "__loose__", name: "Terminals", loose: true, sessions: titles.map((title) => ({ id: `${id}-${title}`, title, kind: "terminal" as const, status: "idle" as const })) }],
});

const rows = buildSessionTree({
  computers: [computer("main", ["a", "b"]), computer("mac", ["c"])],
  selection: "all", collapsed: {}, filter: "",
  chats: [{ id: "chat-1", title: "Plan", status: "idle" }],
});

const title = (row: ReturnType<typeof adjacentTerminalRow>) => (row?.type === "session" ? row.session.title : null);

describe("next / previous terminal in sidebar order", () => {
  it("walks terminals across computers, wrapping, and skips chats", () => {
    expect(title(adjacentTerminalRow(rows, "s:main:main-a", 1))).toBe("b");
    expect(title(adjacentTerminalRow(rows, "s:main:main-b", 1))).toBe("c");
    expect(title(adjacentTerminalRow(rows, "s:mac:mac-c", 1))).toBe("a");
    expect(title(adjacentTerminalRow(rows, "s:main:main-a", -1))).toBe("c");
  });

  it("starts at the first (next) or last (previous) terminal when none is selected", () => {
    expect(title(adjacentTerminalRow(rows, null, 1))).toBe("a");
    expect(title(adjacentTerminalRow(rows, "chat:chat-1", -1))).toBe("c");
  });

  it("reads Cmd+] / Cmd+[ on macOS and Ctrl+Shift+] / [ elsewhere, nothing else", () => {
    const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
    expect(terminalNavigationStep(key("BracketRight", { metaKey: true }), true)).toBe(1);
    expect(terminalNavigationStep(key("BracketLeft", { metaKey: true }), true)).toBe(-1);
    expect(terminalNavigationStep(key("BracketRight", { metaKey: true, altKey: true }), true)).toBeNull();
    expect(terminalNavigationStep(key("BracketRight", { ctrlKey: true, shiftKey: true }), false)).toBe(1);
    expect(terminalNavigationStep(key("BracketRight", { ctrlKey: true }), false)).toBeNull();
  });
});
