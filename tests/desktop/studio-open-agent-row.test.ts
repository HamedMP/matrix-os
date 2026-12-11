// @vitest-environment jsdom
// WS-4: an agent row whose terminal the sidebar list does not hold still opens (D63): on this computer as a terminal
// tab by its ref (the pane reports a stale or missing terminal), on another runtime slot through the Agents opener that
// switches to that computer first. Faults detected: an unlisted agent row doing nothing; another computer's terminal ids
// opened on this computer; an inert row (no terminal ref) opening anything.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openAgentTerminal = vi.hoisted(() => vi.fn(async (
  _ref: { kind: string; workspaceId: string; tabId: string }, _slot: string, _open?: (name: string) => void, _signal?: AbortSignal,
) => undefined));
vi.mock("@desktop/renderer/src/features/agents/open-agent-terminal", () => ({ openAgentTerminal }));

import type { SidebarRow } from "@matrix-os/ui/studio";
import { openStudioRow, selectStudioRow, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { useStudioMainTerminal } from "@desktop/renderer/src/features/studio/studio-main-terminal";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

const agentRow = (computerId: string, extra: Partial<Extract<SidebarRow, { type: "session" }>> = {}): SidebarRow => ({
  type: "session", key: `a:${computerId}:n1`, depth: 0, computerId, projectId: "__loose__", terminalKey: `t:${computerId}:tws_x:tt_y`,
  session: { id: "tws_x:tt_y", title: "worker", kind: "agent", status: "needs-you" }, node: { nodeId: "n1", role: "agent", name: "worker", runtimeSlot: computerId.slice("computer:".length) },
  ...extra,
});

beforeEach(() => { useStudioTabsView.getState().setMounted(true); });
afterEach(() => {
  useStudioTabsView.getState().setMounted(false);
  openAgentTerminal.mockClear();
});

describe("openStudioRow › agent rows (WS-4, D63)", () => {
  it("another computer's agent row opens through the Agents opener on its runtime slot", () => {
    openStudioRow(agentRow("computer:qa"), "computer:primary");
    expect(openAgentTerminal).toHaveBeenCalledWith({ kind: "terminal", workspaceId: "tws_x", tabId: "tt_y" }, "qa", expect.any(Function), expect.any(AbortSignal));
    openAgentTerminal.mock.lastCall?.[2]?.("tws_x:tt_y");
    expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)).toMatchObject({ kind: "terminal", sessionName: "tws_x:tt_y" });
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "terminals")).toBe(false);
  });

  it("this computer's unlisted agent row opens its terminal tab by ref", () => {
    openStudioRow(agentRow("computer:primary"), "computer:primary");
    expect(openAgentTerminal).not.toHaveBeenCalled();
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "terminal" && tab.sessionName === "tws_x:tt_y")).toBe(true);
  });

  it("an inert agent row opens nothing", () => {
    openStudioRow(agentRow("computer:qa", { inert: true }), "computer:primary");
    expect(openAgentTerminal).not.toHaveBeenCalled();
  });

  it("uses the verified remote callback for primary selection without adding a tab or taking over a newer selection", () => {
    useTabs.setState({ tabs: [], activeTabId: null });
    useStudioTabsView.getState().setMounted(true);
    try {
      selectStudioRow(agentRow("computer:qa"), "computer:primary");
      const verifiedOpen = openAgentTerminal.mock.lastCall?.[2];
      expect(openAgentTerminal.mock.lastCall?.[1]).toBe("qa");
      verifiedOpen?.("tws_x:tt_y");
      expect(useStudioMainTerminal.getState().selection?.tab.sessionName).toBe("tws_x:tt_y");
      expect(useTabs.getState().tabs).toEqual([]);
      selectStudioRow(agentRow("computer:primary", { session: { id: "tws_x:tt_new", title: "Newer", kind: "terminal", status: "idle" } }), "computer:primary");
      verifiedOpen?.("tws_x:tt_y");
      expect(useStudioMainTerminal.getState().selection?.tab.sessionName).toBe("tws_x:tt_new");
      expect(useTabs.getState().tabs).toEqual([]);
    } finally {
      useStudioTabsView.getState().setMounted(false);
      useStudioMainTerminal.setState({ selection: null });
    }
  });
});
