// @vitest-environment jsdom
// Herdr Cmd+W (spec 2706) in Electron Studio: ends the focused current-computer terminal, asking first only while
// a program runs, in the pane (non-blocking, never a modal); an idle shell ends at once; Escape keeps it.
// Faults detected: a modal/native confirm, asking for an idle shell, ending without confirmation while an agent works.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { runStudioShortcut, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { EndTerminalConfirm, useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";

let deleteSession: ReturnType<typeof vi.fn>;
beforeEach(() => {
  useStudioTabsView.getState().setMounted(true);
  useEndTerminalRequest.getState().clear();
  useConnection.setState({ api: {} as never });
  deleteSession = vi.fn().mockResolvedValue(true);
  useShellSessions.setState({ deleteSession } as never);
});
afterEach(() => { cleanup(); useStudioTabsView.getState().setMounted(false); });

function openTerminal(session: Record<string, unknown>) {
  useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "warm-tide", ...session } as never] });
  useTabs.getState().openTab({ kind: "terminal", title: "Terminal", sessionName: "tws_a:tt_1" });
  return useTabs.getState().activeTabId!;
}

describe("Cmd+W on a Studio terminal", () => {
  it("asks in the pane while an agent works, and ends it only on End", async () => {
    const tabId = openTerminal({ agent: "claude", agentVisualStatus: "running" });
    const onEnded = vi.fn();
    render(<EndTerminalConfirm tabId={tabId} onEnded={onEnded} />);
    act(() => { expect(runStudioShortcut("tabs.close")).toBe(true); });
    expect(deleteSession).not.toHaveBeenCalled();
    const card = screen.getByRole("alertdialog", { name: "End warm-tide?" });
    expect(card).toHaveTextContent("claude is still running.");
    expect(screen.getByRole("button", { name: "End" })).toHaveFocus();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
    expect(deleteSession).toHaveBeenCalledWith(expect.anything(), "tws_a:tt_1");
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("Escape keeps the terminal running", () => {
    const tabId = openTerminal({ agent: "codex", agentVisualStatus: "waiting" });
    render(<EndTerminalConfirm tabId={tabId} onEnded={vi.fn()} />);
    act(() => { runStudioShortcut("tabs.close"); });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it("an idle shell ends without asking", async () => {
    openTerminal({ visualStatus: "idle" });
    await act(async () => { runStudioShortcut("tabs.close"); });
    expect(useEndTerminalRequest.getState().pending).toBeNull();
    expect(deleteSession).toHaveBeenCalledWith(expect.anything(), "tws_a:tt_1");
  });

  it("a terminal the sessions store does not know just closes its tab", () => {
    useShellSessions.setState({ sessions: [] });
    useTabs.getState().openTab({ kind: "terminal", title: "x", sessionName: "local:t9" });
    const before = useTabs.getState().tabs.length;
    act(() => { runStudioShortcut("tabs.close"); });
    expect(useEndTerminalRequest.getState().pending).toBeNull();
    expect(useTabs.getState().tabs.length).toBe(before - 1);
  });
});
