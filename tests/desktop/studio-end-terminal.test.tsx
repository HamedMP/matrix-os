// @vitest-environment jsdom
// Herdr Cmd+W (spec 2706): in Electron Studio it ends a current-computer terminal after asking; it never ends one
// without confirmation, and other tabs (or terminals the store does not know) still just close.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { runStudioShortcut, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { EndTerminalDialog, useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  useStudioTabsView.getState().setMounted(true);
  useEndTerminalRequest.getState().clear();
});
afterEach(() => { cleanup(); useStudioTabsView.getState().setMounted(false); });

describe("Cmd+W on a Studio terminal", () => {
  it("asks before ending a current-computer terminal, and ends it only on confirm", async () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "warm-tide" } as never] });
    const deleteSession = vi.spyOn(useShellSessions.getState(), "deleteSession").mockResolvedValue(true);
    useConnection.setState({ api: {} as never });
    useTabs.getState().openTab({ kind: "terminal", title: "Terminal", sessionName: "tws_a:tt_1" });
    const onEnded = vi.fn();
    render(<EndTerminalDialog onEnded={onEnded} />);
    act(() => { expect(runStudioShortcut("tabs.close")).toBe(true); });
    expect(deleteSession).not.toHaveBeenCalled();
    expect(screen.getByText("End warm-tide?")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End terminal" })); });
    expect(deleteSession).toHaveBeenCalledWith(expect.anything(), "tws_a:tt_1");
    expect(onEnded).toHaveBeenCalledTimes(1);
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
