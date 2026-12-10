// @vitest-environment jsdom
// Figma L10.2 "Right-click an agent session": a current-computer terminal row offers Open in new tab, Rename,
// Copy resume command (when known), Stop agent (while an agent runs) and Delete (asks while a program runs).
// Faults detected: dead items for features that do not exist, Delete ending a running agent without asking.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRowMenu, sidebarRowMenus, studioHost, subscribeSidebarRename } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { registerTerminalRowMenu, setTerminalRowMenuComputer, setTerminalRowMenuPresence } from "@desktop/renderer/src/features/studio/terminal-row-menu";
import { useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";
import { useStudioPaneTrees } from "@desktop/renderer/src/stores/studio/studio-pane-trees";

const ctx = { rowKind: "session" as const, id: "tws_a:tt_1", computerId: "computer:primary" };
const labels = () => buildRowMenu(ctx, sidebarRowMenus.list(), () => true).map((section) => [section.group, section.items.map((item) => item.label)]);

beforeEach(() => {
  sidebarRowMenus.clear();
  setTerminalRowMenuComputer("computer:primary");
  registerTerminalRowMenu();
  useEndTerminalRequest.getState().clear();
});
afterEach(() => { sidebarRowMenus.clear(); vi.restoreAllMocks(); });

describe("terminal row menu (L10.2)", () => {
  it("offers Figma's working items for a running agent, in Figma's groups", () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "fix-ci", agent: "claude", agentVisualStatus: "running", attachCommand: "matrix shell connect --tab fix-ci" } as never] });
    // Figma L10.2: two groups, the row's actions then Stop agent / Archive / Delete (one divider, not one per item).
    expect(labels()).toEqual([
      ["open", ["Open in new tab", "Open to the side", "Rename", "Copy ID"]],
      ["destructive", ["Stop agent", "Delete"]],
    ]);
  });

  // Lead (L10.2 on QA): Figma keeps Stop agent neutral and reserves red for Delete.
  it("Stop agent is not red; Delete is", () => {
    expect(sidebarRowMenus.get("session.stop")!.destructive).toBe(false);
    expect(sidebarRowMenus.get("session.delete")!.destructive ?? true).toBe(true);
  });

  // Lead (L10.2): Open to the side shows the terminal beside the focused pane of the active Studio terminal tab.
  it("Open to the side asks the active terminal tab to show it beside the focused pane", () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "shell", visualStatus: "idle" } as never] });
    useStudioPaneTrees.setState({ besideRequest: null });
    useTabs.setState({ tabs: [{ id: "tab-9", kind: "terminal", title: "main", sessionName: "tws_a:tt_2" } as never], activeTabId: "tab-9" });
    sidebarRowMenus.get("session.open-side")!.run(ctx);
    expect(useStudioPaneTrees.getState().besideRequest).toEqual({ tabId: "tab-9", terminal: "tws_a:tt_1" });
  });

  it("a plain idle shell has no Stop agent or resume command; another computer's row only opens", () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "shell", visualStatus: "idle" } as never] });
    expect(labels().flatMap(([, items]) => items as string[])).toEqual(["Open in new tab", "Open to the side", "Rename", "Copy ID", "Delete"]);
    expect(buildRowMenu({ ...ctx, computerId: "computer:other" }, sidebarRowMenus.list(), () => true).flatMap((s) => s.items.map((i) => i.label))).toEqual(["Open in new tab"]);
  });

  // Hamed 2026-12-10: Rename edits the sidebar row in place; Copy ID copies the terminal's tab ID.
  it("Rename starts the sidebar's inline edit and Copy ID copies the tab ID", async () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "shell", visualStatus: "idle" } as never] });
    const renames: string[] = [];
    const stop = subscribeSidebarRename((id) => renames.push(id));
    sidebarRowMenus.get("session.rename")!.run(ctx);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    stop();
    expect(renames).toEqual(["tws_a:tt_1"]);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    sidebarRowMenus.get("session.copy-id")!.run(ctx);
    expect(writeText).toHaveBeenCalledWith("tt_1");
  });

  // Launch item: a terminal whose agent hit a usage limit offers "Choose another account" after Rename.
  it("Choose another account appears only for a limited terminal and opens its harness's pool", () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "fix-ci", agent: "codex", agentVisualStatus: "waiting" } as never] });
    setTerminalRowMenuPresence((name) => (name === "tws_a:tt_1" ? { agent: "codex", status: "needs-you", kind: "limit", activity: null } : null));
    expect(labels()[0]).toEqual(["open", ["Open in new tab", "Open to the side", "Rename", "Choose another account", "Copy ID"]]);
    const opened: unknown[] = [];
    const unbind = studioHost.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    sidebarRowMenus.get("session.account-pool")!.run(ctx);
    unbind();
    expect(opened).toEqual([["agents-providers", { pool: "codex" }]]);
    setTerminalRowMenuPresence(() => ({ agent: "codex", status: "needs-you", kind: "permission", activity: null }));
    expect(labels().flatMap(([, items]) => items as string[])).not.toContain("Choose another account");
    setTerminalRowMenuPresence(() => null);
  });

  it("Delete asks in the pane while an agent runs, and never ends it directly", () => {
    const deleteSession = vi.fn().mockResolvedValue(true);
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", subtitle: "fix-ci", agent: "claude", agentVisualStatus: "running" } as never], deleteSession } as never);
    useConnection.setState({ api: {} as never });
    sidebarRowMenus.get("session.delete")!.run(ctx);
    expect(useEndTerminalRequest.getState().pending).toMatchObject({ sessionName: "tws_a:tt_1", program: "claude", tabId: useTabs.getState().activeTabId });
    expect(deleteSession).not.toHaveBeenCalled();
  });
});

it("pins the selected Electron terminal through the optimistic session store", async () => {
  const api = { patch: vi.fn().mockResolvedValue({}) };
  useConnection.setState({ api: api as never });
  useShellSessions.setState({ sessions: [{ name: ctx.id, workspaceId: "tws_a", tabId: "tt_1", revision: 6, pinned: false } as never] });
  const action = buildRowMenu(ctx, sidebarRowMenus.list(), () => true).flatMap(section => section.items).find(item => item.label === "Pin");
  expect(action).toBeDefined();
  action!.run?.(ctx);
  expect(useShellSessions.getState().sessions[0]?.pinned).toBe(true);
  await vi.waitFor(() => expect(api.patch).toHaveBeenCalledWith("/api/terminal/workspaces/tws_a/tabs/tt_1/ui-state", { pinned: true, baseRevision: 6 }));
  expect(labels().flat(2)).toContain("Unpin");
  useConnection.setState({ api: null });
  expect(labels().flat(2)).not.toContain("Unpin");
});


it("resolves Electron resume facts only on the row's computer and refuses a replaced session on click", async () => {
  const terminal = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;
  const incarnation = `ti_${"c".repeat(32)}`;
  const context = { rowKind: "session" as const, id: terminal, incarnation, computerId: "computer:build" };
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const post = vi.fn()
    .mockResolvedValueOnce({ ok: true, result: { available: true, harness: "claude", sessionId: id, command: `claude --resume ${id}`, cwd: "projects/work" } })
    .mockResolvedValueOnce({ ok: true, result: { available: false, reason: "incarnation_mismatch" } });
  const connectedPost = vi.fn();
  const forRuntime = vi.fn(() => ({ post }));
  const clipboard = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: clipboard }, configurable: true });
  const original = useConnection.getState();
  const inventory = useRuntimeComputers.getState().computers;
  useConnection.setState({ api: { forRuntime, post: connectedPost } as never, runtimeSlot: "primary" });
  useRuntimeComputers.setState({ computers: [{ runtimeSlot: "build" } as never] });
  try {
    const action = sidebarRowMenus.get("session.resume");
    expect(action?.resolve).toBeTypeOf("function");
    const signal = new AbortController().signal;
    await expect(action!.resolve!(context, signal)).resolves.toBe(true);
    action!.run(context);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(clipboard).not.toHaveBeenCalled();
    expect(connectedPost).not.toHaveBeenCalled();
    expect(forRuntime.mock.calls).toEqual([["build"], ["build"]]);
    expect(post).toHaveBeenNthCalledWith(1, "/api/v1/agents.sessions.resumeCommand", {
      sessionRef: `terminal:${terminal}`, incarnation,
    }, expect.objectContaining({ signal }));
  } finally {
    useConnection.setState(original);
    useRuntimeComputers.setState({ computers: inventory });
  }
});
