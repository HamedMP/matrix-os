import { describe, expect, it } from "vitest";
import { MAX_VIEW_STATE_BYTES, viewStateBytes } from "@matrix-os/contracts/view-registry";
import {
  closeWindow, emptyLayout, focusWindow, minimizeWindow, moveWindow, openWindow, parseLayout, taskbarItems, type XpItemRef,
} from "../../packages/ui/src/views/xp-classic/model";

const chat: XpItemRef = { kind: "chat", id: "chat_1" };
const term: XpItemRef = { kind: "terminal", id: "tt_1", workspaceId: "tws_1" };

describe("XP Classic window model (B3)", () => {
  it("opens items as windows by id, newest on top, and reopening focuses instead of duplicating", () => {
    let layout = openWindow(emptyLayout(), chat);
    layout = openWindow(layout, term);
    expect(layout.windows.map((w) => w.ref.id)).toEqual(["chat_1", "tt_1"]);
    expect(layout.focused).toBe("terminal:tt_1");
    layout = openWindow(layout, chat);
    expect(layout.windows).toHaveLength(2);
    expect(layout.focused).toBe("chat:chat_1");
    expect(layout.windows.at(-1)!.ref.id).toBe("chat_1");
  });

  it("minimizes, restores on focus, moves within bounds, and closes", () => {
    let layout = openWindow(openWindow(emptyLayout(), chat), term);
    layout = minimizeWindow(layout, "terminal:tt_1");
    expect(layout.windows.find((w) => w.key === "terminal:tt_1")!.minimized).toBe(true);
    expect(layout.focused).toBe("chat:chat_1");
    layout = focusWindow(layout, "terminal:tt_1");
    expect(layout.windows.find((w) => w.key === "terminal:tt_1")!.minimized).toBe(false);
    layout = moveWindow(layout, "terminal:tt_1", { x: -500, y: 99_999 });
    const moved = layout.windows.find((w) => w.key === "terminal:tt_1")!;
    expect(moved.x).toBeGreaterThanOrEqual(0);
    expect(moved.y).toBeLessThanOrEqual(10_000);
    layout = closeWindow(layout, "terminal:tt_1");
    expect(layout.windows.map((w) => w.key)).toEqual(["chat:chat_1"]);
  });

  it("keeps taskbar order when focus changes the stacking", () => {
    let layout = openWindow(openWindow(emptyLayout(), chat), term);
    layout = focusWindow(layout, "chat:chat_1");
    expect(layout.windows.at(-1)!.key).toBe("chat:chat_1");
    expect(taskbarItems(layout).map((item) => item.key)).toEqual(["chat:chat_1", "terminal:tt_1"]);
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("lists taskbar buttons in open order with focus and minimized state", () => {
    let layout = openWindow(openWindow(emptyLayout(), chat), term);
    layout = minimizeWindow(layout, "chat:chat_1");
    expect(taskbarItems(layout)).toEqual([
      { key: "chat:chat_1", ref: chat, active: false, minimized: true },
      { key: "terminal:tt_1", ref: term, active: true, minimized: false },
    ]);
  });

  // Fault: a corrupted or hostile saved layout breaks the view or grows without bound.
  it("parses a saved layout defensively and keeps it under the views.state limit", () => {
    expect(parseLayout({ windows: "nope" })).toEqual(emptyLayout());
    const many = { version: 1, windows: Array.from({ length: 500 }, (_, i) => ({ ref: { kind: "chat", id: `c${i}` }, x: 0, y: 0, w: 400, h: 300, minimized: false })) };
    const parsed = parseLayout(many);
    expect(parsed.windows.length).toBeLessThanOrEqual(32);
    expect(viewStateBytes(parsed)).toBeLessThan(MAX_VIEW_STATE_BYTES);
    expect(parseLayout({ version: 1, windows: [{ ref: { kind: "evil", id: "x" } }] }).windows).toEqual([]);
  });
});
