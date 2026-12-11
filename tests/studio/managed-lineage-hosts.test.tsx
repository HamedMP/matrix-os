import React from "react";
import "@testing-library/jest-dom/vitest";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { TerminalTab } from "@matrix-os/contracts";
import { createAgentsClient, createSharedAgentsInbox, type SharedAgentsInbox } from "@matrix-os/ui/agents";
import {
  DEFAULT_SIDEBAR_CONFIG, SidebarTree, agentRowTerminalTarget, buildSidebarModel,
  type SidebarAgentSource, type SidebarRow, type SidebarTerminalSource,
} from "@matrix-os/ui/studio";
import { useDesktopSidebarAgents } from "../../desktop/src/renderer/src/features/studio/use-desktop-sidebar-sources";
import { useWebSidebarAgents } from "../../shell/src/components/studio/use-web-sidebar-sources";
import { managedLineageFixture, PARENT } from "../gateway/agents/managed-lineage-fixture";

// Keep the real gateway and runtime on Vitest's Node module path while mounting
// the same renderer adapters into a disposable DOM.
const dom = new JSDOM("<!doctype html><body></body>", { url: "https://matrix.test/" });
let testing: typeof import("@testing-library/react");
beforeAll(async () => {
  const { window } = dom;
  for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLButtonElement", "Element", "Node", "MutationObserver"] as const) {
    vi.stubGlobal(key, window[key]);
  }
  vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  testing = await import("@testing-library/react");
});
afterAll(() => {
  dom.window.close();
  vi.unstubAllGlobals();
});

type Props = {
  shared: SharedAgentsInbox;
  terminals: readonly SidebarTerminalSource[];
  open: (row: SidebarRow) => void;
};

function Rows({ agents, computerId, terminals, open }: Pick<Props, "terminals" | "open"> & {
  agents: readonly SidebarAgentSource[]; computerId: string;
}) {
  const { rows } = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "none" }, {
    computers: [{ id: computerId, label: "Main computer", kind: "matrix", connection: "connected", projects: [], terminals }],
    agents, now: Date.now(),
  });
  return <SidebarTree rows={rows} onOpen={open} onToggle={() => undefined} initialHeight={900} />;
}

function WebRows(props: Props) {
  const computerId = "computer:web-document";
  return <Rows {...props} computerId={computerId} agents={useWebSidebarAgents(props.shared, computerId)} />;
}

function ElectronRows(props: Props) {
  return <Rows {...props} computerId="computer:primary" agents={useDesktopSidebarAgents(props.shared)} />;
}

const rowTerminal = (tab: TerminalTab): SidebarTerminalSource => ({
  id: `${tab.workspaceId}:${tab.id}`, title: tab.name, incarnation: tab.incarnation, status: "idle",
});

it.each([["Web", WebRows], ["Electron", ElectronRows]] as const)(
  "opens the managed worker's exact sidebar origin on %s and declines a reused pane",
  async (_host, Host) => {
    const { cleanup, fireEvent, render, screen, waitFor } = testing;
    const fixture = await managedLineageFixture();
    const open = vi.fn<(row: SidebarRow) => void>();
    const client = createAgentsClient({
      request: fixture.ownerRequest,
      socketUrl: () => "ws://matrix.test/ws/agents/stream",
      createSocket: () => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }),
    });
    const shared = createSharedAgentsInbox(() => [{ computerId: "primary", name: "Main computer", client }]);
    try {
      expect((await fixture.spawn(PARENT)).status).toBe(201);
      await waitFor(async () => { expect(await fixture.readNodes()).toHaveLength(2); });
      const terminals = fixture.tabs.map(rowTerminal);
      const worker = fixture.tabs[2]!;
      const view = render(<Host shared={shared} terminals={terminals} open={open} />);
      const coordinator = await screen.findByRole("treeitem", { name: /^Coordinator/ });
      const child = await screen.findByRole("treeitem", { name: /^Worker, subagent/ });
      expect(Number(child.getAttribute("aria-level"))).toBe(Number(coordinator.getAttribute("aria-level")) + 1);
      const sameName = screen.getByRole("treeitem", { name: "Worker" });
      expect(sameName).toHaveAttribute("aria-level", coordinator.getAttribute("aria-level"));

      fireEvent.click(child);
      expect(open).toHaveBeenCalledTimes(1);
      const selected = open.mock.lastCall![0];
      expect(agentRowTerminalTarget(selected)).toEqual({ runtimeSlot: "primary", workspaceId: worker.workspaceId, tabId: worker.id });
      expect(selected).toMatchObject({ session: { incarnation: worker.incarnation } });

      const replacement = { ...worker, name: "Replacement", incarnation: `ti_${"c".repeat(32)}` };
      view.rerender(<Host shared={shared} terminals={[...terminals.slice(0, 2), rowTerminal(replacement)]} open={open} />);
      fireEvent.click(screen.getByRole("treeitem", { name: /^Worker, subagent/ }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("treeitem", { name: "Replacement" })).toHaveAttribute("aria-level", coordinator.getAttribute("aria-level"));
    } finally {
      cleanup();
      shared.reset(() => []);
      await fixture.dispose();
    }
  },
  25_000,
);
