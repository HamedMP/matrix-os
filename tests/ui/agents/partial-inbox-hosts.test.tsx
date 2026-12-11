// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BROWSER_RUNS_REQUIRED_FLAGS, bindBrowserRunsClient, createBrowserRunsFixtureClient } from "@matrix-os/ui/browser-runs";
import { registerTabSurface, studioHost } from "@matrix-os/ui/studio";
import { AgentsWindow } from "../../../shell/src/components/agents/AgentsWindow";
import AgentsTab from "../../../desktop/src/renderer/src/features/agents/AgentsTab";
import { openDesktopFolderAgentTask, useDesktopFolderAgentTaskReady } from "../../../desktop/src/renderer/src/features/agents/studio-registrations";
import { useConnection } from "../../../desktop/src/renderer/src/stores/connection";
import { openWebFolderAgentTask, useWebFolderAgentTaskReady } from "../../../shell/src/components/agents/studio-registrations";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

const fixture = vi.hoisted(() => ({ store: null as AgentsInboxStore | null, flags: new Set<string>() }));
vi.mock("../../../shell/src/components/agents/shared", () => ({ webAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, webAgentsInbox: { store: () => fixture.store } }));
vi.mock("../../../desktop/src/renderer/src/features/agents/shared", () => ({ desktopAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, desktopAgentsInbox: { store: () => fixture.store } }));
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => fixture.flags.has(flag),
  shellRegistryFlagLookup: () => ({ isFlagOn: (flag: string) => fixture.flags.has(flag) }),
}));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopFlagLookup: () => (flag: string) => fixture.flags.has(flag),
  desktopRegistryFlagLookup: () => ({ isFlagOn: (flag: string) => fixture.flags.has(flag) }),
}));
afterEach(cleanup);

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

it.each([
  ["Web Studio", AgentsWindow, openWebFolderAgentTask, useWebFolderAgentTaskReady],
  ["Electron Studio", AgentsTab, openDesktopFolderAgentTask, useDesktopFolderAgentTaskReady],
] as const)("opens the existing Agents picker for one verified folder in %s", async (_host, Surface, openTask, useReady) => {
  const store = createAgentsFixtureStore();
  const target = { runtimeSlot: "build", folderPath: "work/child", projectId: "proj_folder" };
  const openTab = vi.fn();
  const launch = vi.spyOn(store.clientFor("build")!, "spawn");
  const fallbackLaunch = vi.spyOn(store.clientFor("primary")!, "spawn");
  const initialConnection = useConnection.getState();
  fixture.store = store;
  const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  try {
    expect(openTask(target)).toBe(false);
    fixture.flags.add("studio_v2_agents");
    if (Surface === AgentsTab) {
      useConnection.setState({ status: "signed-out", api: null });
      expect(openTask(target)).toBe(false);
      useConnection.setState({ status: "signed-in", api: {} as never });
    }
    const readiness = renderHook(({ slot }: { slot: string | null }) => useReady(slot), { initialProps: { slot: "missing" } });
    expect(readiness.result.current).toBe(false);
    expect(openTask({ ...target, runtimeSlot: "missing" })).toBe(false);
    expect(openTask({ ...target, folderPath: "" })).toBe(false);
    expect(openTask({ ...target, folderPath: "work/../child" })).toBe(false);
    expect(openTab).not.toHaveBeenCalled();
    readiness.rerender({ slot: target.runtimeSlot });
    expect(readiness.result.current).toBe(true);
    expect(openTask(target)).toBe(true);
    expect(openTab).toHaveBeenCalledExactlyOnceWith({ kind: "builtin", computerId: "computer:primary", path: "__agents__" }, { title: "Agents", focus: true });

    render(<Surface onBack={vi.fn()} />);
    const dialog = within(await screen.findByRole("dialog", { name: "New task" }));
    expect(dialog.getByText("~/work/child")).toBeVisible();
    expect(dialog.getByText("build-server")).toBeVisible();
    expect(store.runningCommand?.current()).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull();
    expect(launch).not.toHaveBeenCalled();
    expect(fallbackLaunch).not.toHaveBeenCalled();
  } finally {
    cleanup(); store.stop(); unbind(); fixture.flags.clear(); fixture.store = null;
    useConnection.setState(initialConnection, true);
  }
});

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
