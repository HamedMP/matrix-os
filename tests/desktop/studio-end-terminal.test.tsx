// @vitest-environment jsdom
// The explicit End intent asks in the focused pane while a program runs.
// Hide keeps the terminal running, and a refused End keeps the view and tree.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { singlePaneTab, splitPane } from "@matrix-os/ui/terminal-pane-tree";
import { useStudioPaneTrees } from "@desktop/renderer/src/stores/studio/studio-pane-trees";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { runStudioShortcut, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { requestTerminalPaneClose } from "@desktop/renderer/src/features/studio/close-focused-terminal";
import { EndTerminalConfirm, useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";

const operator = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@desktop/renderer/src/lib/operator", async (load) => ({ ...(await load<object>()), invoke: operator.invoke }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", async (load) => {
  const actual = await load<typeof import("sonner")>();
  return { ...actual, toast: Object.assign(actual.toast, { error: toastError }) };
});

const workspaceId = `tws_${"1".repeat(32)}`;
const terminal = (digit: string) => `tt_${digit.repeat(32)}`;
const origin = `${workspaceId}:${terminal("2")}`;
const second = `${workspaceId}:${terminal("3")}`;
const incarnation = `ti_${"4".repeat(32)}`;
const endPath = (name: string) => `/api/terminal/workspaces/${workspaceId}/tabs/${name.split(":")[1]}/end?expectedIncarnation=${incarnation}`;
const endRequest = vi.fn<(path: string) => Promise<Response>>();
beforeEach(() => {
  useStudioTabsView.getState().setMounted(true);
  useEndTerminalRequest.getState().clear();
  useStudioPaneTrees.setState({ trees: {}, order: [] });
  useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary" });
  useTabs.setState({ tabs: [], activeTabId: null });
  endRequest.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  operator.invoke.mockReset();
  toastError.mockReset();
});
afterEach(() => { cleanup(); useStudioTabsView.getState().setMounted(false); });

function openTerminal(session: Record<string, unknown>) {
  useShellSessions.setState({ sessions: [{ name: origin, workspaceId, tabId: terminal("2"), incarnation, subtitle: "warm-tide", ...session } as never] });
  useTabs.getState().openTab({ kind: "terminal", title: "Terminal", sessionName: origin });
  return useTabs.getState().activeTabId!;
}

function requestEnd(id: string, intent: "end" | "focused" = "end") {
  const tab = useTabs.getState().tabs.find((item) => item.id === id)!;
  requestTerminalPaneClose(tab, () => useTabs.getState().closeTab(id), intent, undefined, undefined, {
    kind: "hosted", computerId: "computer:primary", generation: 1, signal: new AbortController().signal,
    target: { ownerId: "owner", machineId: "machine", runtimeSlot: "primary" }, request: endRequest,
  });
}

describe("Studio terminal pane lifecycle", () => {
  it("asks in the pane while an agent works, and ends it only on End", async () => {
    const tabId = openTerminal({ agent: "claude", agentVisualStatus: "running" });
    render(<EndTerminalConfirm tabId={tabId} />);
    act(() => requestEnd(tabId));
    expect(endRequest).not.toHaveBeenCalled();
    const card = screen.getByRole("alertdialog", { name: "End warm-tide?" });
    expect(card).toHaveTextContent("claude is still running.");
    expect(screen.getByRole("button", { name: "End" })).toHaveFocus();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
    expect(endRequest).toHaveBeenCalledWith(endPath(origin), expect.objectContaining({ method: "DELETE" }));
    expect(useTabs.getState().tabs.some((tab) => tab.id === tabId)).toBe(false);
  });

  it("Escape keeps the terminal running", () => {
    const tabId = openTerminal({ agent: "codex", agentVisualStatus: "waiting" });
    render(<EndTerminalConfirm tabId={tabId} />);
    act(() => requestEnd(tabId));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(endRequest).not.toHaveBeenCalled();
  });

  it("an idle shell closes only its view", async () => {
    const id = openTerminal({ visualStatus: "idle" });
    await act(async () => { runStudioShortcut("tabs.close"); });
    expect(useEndTerminalRequest.getState().pending).toBeNull();
    expect(endRequest).not.toHaveBeenCalled();
    expect(useTabs.getState().tabs.some((tab) => tab.id === id)).toBe(false);
  });

  it.each([false, true])("confirms the focused split terminal and preserves the other session (origin focused = %s)", async (originFocused) => {
    const tabId = openTerminal({ program: { name: "vim" } });
    useShellSessions.setState((s) => ({ sessions: [...s.sessions, { name: second, workspaceId, tabId: terminal("3"), incarnation, subtitle: "build", program: { name: "make" } } as never] }));
    const solo = singlePaneTab(origin, () => crypto.randomUUID());
    const tree = splitPane(solo, solo.focus, "right", second, () => crypto.randomUUID())!;
    if (originFocused) tree.focus = solo.focus;
    const target = originFocused ? origin : second;
    const sibling = originFocused ? second : origin;
    useStudioPaneTrees.getState().save(tabId, { origin, tab: tree });
    render(<EndTerminalConfirm tabId={tabId} />);
    act(() => requestEnd(tabId));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(originFocused ? "vim" : "make");
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(endRequest).not.toHaveBeenCalled();
    expect(useStudioPaneTrees.getState().trees[tabId]?.tab).toEqual(tree);
    act(() => requestEnd(tabId));
    endRequest.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("It could not be ended.");
    expect(useStudioPaneTrees.getState().trees[tabId]?.tab).toEqual(tree);
    // A concurrent inventory refresh can see the successful deletion before End receives its response.
    endRequest.mockImplementationOnce(async () => {
      useTabs.getState().reconcileTerminalSessions([sibling]);
      return new Response(null, { status: 204 });
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
    for (const [path] of endRequest.mock.calls) expect(path).toBe(endPath(target));
    useTabs.getState().reconcileTerminalSessions([sibling]);
    expect(useTabs.getState().tabs.find((tab) => tab.id === tabId)?.sessionName).toBe(sibling);
    expect(useStudioPaneTrees.getState().trees[tabId]?.tab.root).toMatchObject({ type: "leaf", terminal: sibling });
  });

  it("a terminal the sessions store does not know just closes its tab", () => {
    useShellSessions.setState({ sessions: [] });
    useTabs.getState().openTab({ kind: "terminal", title: "x", sessionName: "local:t9" });
    const before = useTabs.getState().tabs.length;
    act(() => { runStudioShortcut("tabs.close"); });
    expect(useEndTerminalRequest.getState().pending).toBeNull();
    expect(useTabs.getState().tabs.length).toBe(before - 1);
  });
  // Hamed 2026-12-13: ⌘W on a terminal's only pane said "Couldn't end this terminal." Hosted runtimes
  // don't report the foreground program yet, so the focused End had no proof and gave up at once.
  describe("⌘W on the only pane", () => {
    it("ends a hosted idle shell whose foreground isn't reported, without an error", async () => {
      const tabId = openTerminal({ visualStatus: "idle" });
      await act(async () => { requestEnd(tabId, "focused"); });
      expect(toastError).not.toHaveBeenCalled();
      expect(endRequest).toHaveBeenCalledWith(endPath(origin), expect.objectContaining({ method: "DELETE" }));
      expect(useTabs.getState().tabs.some((tab) => tab.id === tabId)).toBe(false);
    });

    it("asks before ending a hosted terminal whose agent is working, then ends it on End", async () => {
      const tabId = openTerminal({ agent: "codex", agentVisualStatus: "running" });
      render(<EndTerminalConfirm tabId={tabId} />);
      act(() => requestEnd(tabId, "focused"));
      expect(toastError).not.toHaveBeenCalled();
      expect(endRequest).not.toHaveBeenCalled();
      expect(screen.getByRole("alertdialog")).toHaveTextContent("codex is still running.");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
      expect(endRequest).toHaveBeenCalledWith(endPath(origin), expect.objectContaining({ method: "DELETE" }));
      expect(useTabs.getState().tabs.some((tab) => tab.id === tabId)).toBe(false);
    });

    it("asks instead of failing when a local terminal refuses because an unconfirmed program runs", async () => {
      useShellSessions.setState({ sessions: [] });
      useTabs.getState().openTab({ kind: "terminal", title: "orchestrator", sessionName: "local:t9" });
      const tabId = useTabs.getState().activeTabId!;
      operator.invoke.mockImplementation(async (_channel: string, args: { expected?: unknown }) => ({ ok: args.expected === undefined }));
      render(<EndTerminalConfirm tabId={tabId} />);
      await act(async () => { requestEnd(tabId, "focused"); });
      expect(toastError).not.toHaveBeenCalled();
      expect(useTabs.getState().tabs.some((tab) => tab.id === tabId)).toBe(true);
      expect(screen.getByRole("alertdialog")).toHaveTextContent(/still running/);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End" })); });
      expect(operator.invoke).toHaveBeenLastCalledWith("local-terminal:kill", { id: "t9" });
      expect(useTabs.getState().tabs.some((tab) => tab.id === tabId)).toBe(false);
    });
  });
});
