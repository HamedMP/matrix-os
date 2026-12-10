// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BROWSER_RUNS_REQUIRED_FLAGS, bindBrowserRunsClient, createBrowserRunsFixtureClient } from "@matrix-os/ui/browser-runs";
import { registerTabSurface, studioHost } from "@matrix-os/ui/studio";
import { AgentsWindow } from "../../../shell/src/components/agents/AgentsWindow";
import AgentsTab from "../../../desktop/src/renderer/src/features/agents/AgentsTab";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

const fixture = vi.hoisted(() => ({ store: null as AgentsInboxStore | null, flags: new Set<string>() }));
vi.mock("../../../shell/src/components/agents/shared", () => ({ webAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, webAgentsInbox: { store: () => fixture.store } }));
vi.mock("../../../desktop/src/renderer/src/features/agents/shared", () => ({ desktopAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, desktopAgentsInbox: { store: () => fixture.store } }));
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({ useShellFlagLookup: () => (flag: string) => fixture.flags.has(flag) }));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => (flag: string) => fixture.flags.has(flag) }));
afterEach(cleanup);

it.each([["Web Studio", AgentsWindow], ["Electron Studio", AgentsTab]] as const)(
  "opens the registered Computers surface from partial Activity in %s", async (_host, Surface) => {
    const store = createAgentsInboxStore({ computers: ["main", "build"].map(computerId => ({
      computerId, name: computerId, client: createAgentsClient({
        request: async path => {
          if (!path.includes("/inbox")) return Response.json({ nodes: [] });
          if (computerId === "build") return Response.json({ error: "unavailable" }, { status: 503 });
          return Response.json({ items: [], nextCursor: null, counts: { needsYou: 0, open: 0,
            byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 0 } });
        },
        socketUrl: () => "ws://localhost/ws/agents/stream",
        createSocket: () => ({ readyState: 0, close() {}, send() {}, addEventListener() {} }),
      }),
    })) });
    fixture.store = store;
    const unregister = registerTabSurface({ id: "computers", kind: "builtin", path: "__computers__", component: () => null });
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      store.start();
      if (Surface === AgentsWindow) {
        const window = render(<AgentsWindow windowId="agents-window" />);
        await screen.findByTestId("agents-inbox-partial");
        expect(screen.queryByRole("button", { name: "Open computers" })).toBeNull();
        window.unmount();
      }
      render(<Surface />);
      fireEvent.click(await screen.findByRole("button", { name: "Open computers" }));
      expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
    } finally { cleanup(); store.stop(); unbind(); unregister(); fixture.store = null; }
  });

it.each([["Web Studio", AgentsWindow], ["Electron Studio", AgentsTab]] as const)(
  "mounts section 84 in Running only when all browser flags are on in %s", async (_host, Surface) => {
    fixture.store = createAgentsInboxStore({ computers: [] });
    const client = createBrowserRunsFixtureClient();
    const list = vi.spyOn(client, "list");
    const release = bindBrowserRunsClient(client);
    try {
      fixture.flags = new Set(BROWSER_RUNS_REQUIRED_FLAGS);
      fixture.flags.delete("browser_agent_runs");
      const { rerender } = render(<Surface onBack={vi.fn()} />);
      expect(screen.queryByRole("group", { name: "Running filters" })).toBeNull();
      expect(list).not.toHaveBeenCalled();
      fixture.flags.add("browser_agent_runs");
      rerender(<Surface onBack={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: /^Browsers/ }));
      expect((await screen.findAllByTestId("browser-live-tile")).length).toBeGreaterThan(0);
      expect(screen.getByRole("tab", { name: /^Running/ }).getAttribute("aria-selected")).toBe("true");
    } finally { cleanup(); release(); fixture.flags.clear(); fixture.store = null; }
  });
