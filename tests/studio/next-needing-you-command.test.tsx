// @vitest-environment jsdom
// Outcome (Hamed 14:3x UX research, fid-shell's nextNeedingYou, Figma 3b.12 Attention): "Next item that needs you" is
// one registered command on both hosts: in ⌘K and on the sheet with ⌘⇧A (Ctrl+Alt+Shift+A off macOS), and its key
// opens the next waiting row through the host's own openRow.
// Faults detected: the command missing from the palette/sheet, the key doing nothing, a stale row list (a row that
// started waiting after mount never reached), two registrations when a host remounts.
import React from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shortcutEntries, studioCommandForEvent, studioCommands, useNextNeedingYouCommand } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); studioCommands.clear(); });

const row = (key: string, status: string) => ({ type: "session", key, session: { status } });

describe("useNextNeedingYouCommand", () => {
  it("registers one 'Next item that needs you' (⌘⇧A) that opens the next waiting row", () => {
    const openRow = vi.fn();
    const { rerender, unmount } = renderHook(({ rows, current }) => useNextNeedingYouCommand(rows, current, openRow), {
      initialProps: { rows: [row("a", "idle"), row("b", "needs-you"), row("c", "working")], current: "a" as string | null },
    });
    const command = studioCommands.get("studio.next-needing-you")!;
    expect(command).toMatchObject({ title: "Next item that needs you", group: "Attention", shortcut: "Mod+Shift+A" });
    command.run();
    expect(openRow).toHaveBeenLastCalledWith(row("b", "needs-you"));
    // The latest rows, not the ones at mount: c started waiting and is now after the current row b.
    rerender({ rows: [row("a", "idle"), row("b", "needs-you"), row("c", "failed")], current: "b" });
    command.run();
    expect(openRow).toHaveBeenLastCalledWith(row("c", "failed"));
    const mac = /mac/i.test(navigator.platform);
    const key = { code: "KeyA", key: "a", metaKey: mac, ctrlKey: !mac, altKey: !mac, shiftKey: true };
    expect(studioCommandForEvent(key, studioCommands.list(), () => true, mac)?.id).toBe("studio.next-needing-you");
    expect(shortcutEntries(studioCommands.list(), "", [], mac).some((entry) => entry.title === "Next item that needs you")).toBe(true);
    unmount();
    expect(studioCommands.get("studio.next-needing-you")).toBeUndefined();
  });

  // ui-review (t22n): the key must answer even when nothing is waiting. Fault: a silent no-op that reads as broken.
  it("says 'Nothing needs you right now.' when no row is waiting, and opens nothing", () => {
    const openRow = vi.fn();
    const onNothing = vi.fn();
    renderHook(() => useNextNeedingYouCommand([row("a", "idle")], "a", openRow, onNothing));
    studioCommands.get("studio.next-needing-you")!.run();
    expect(openRow).not.toHaveBeenCalled();
    expect(onNothing).toHaveBeenCalledWith("Nothing needs you right now.");
  });
});
