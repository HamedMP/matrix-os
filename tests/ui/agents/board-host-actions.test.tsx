// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioHost } from "@matrix-os/ui/studio";

// Outcome (Figma 85.13): the empty Agents Board offers New chat and New terminal, and each starts one on the host.
// Faults detected: a host that leaves the Board's actions unwired (no buttons), or wires them to the wrong action.
const hoisted = vi.hoisted(() => ({
  newChat: vi.fn(), newWebTerminal: vi.fn(), newStudioTerminal: vi.fn(async () => undefined), activateTab: vi.fn(),
  openTab: vi.fn(),
}));
vi.mock("@matrix-os/ui/mission-control", () => ({
  MISSION_CONTROL_FLAG: "agents_mission_control",
  useMissionBoardCount: () => 0,
  MissionRunningPanel: () => null,
  MissionBoardPanel: ({ onNewChat, onNewTerminal }: { onNewChat?: () => void; onNewTerminal?: () => void }) => <div>
    {onNewChat ? <button type="button" onClick={onNewChat}>New chat</button> : null}
    {onNewTerminal ? <button type="button" onClick={onNewTerminal}>New terminal</button> : null}
  </div>,
}));
vi.mock("../../../shell/src/components/agents/shared", async () => {
  const { createAgentsFixtureStore } = await import("../../../packages/ui/src/agents/agents-fixture");
  const store = createAgentsFixtureStore();
  return { webAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, webAgentsInbox: { store: () => store } };
});
vi.mock("../../../desktop/src/renderer/src/features/agents/shared", async () => {
  const { createAgentsFixtureStore } = await import("../../../packages/ui/src/agents/agents-fixture");
  const store = createAgentsFixtureStore();
  return { desktopAgentsSource: { getGeneration: () => 0, subscribe: () => () => {} }, desktopAgentsInbox: { store: () => store } };
});
vi.mock("@/lib/terminal-session-open", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../desktop/src/renderer/src/features/mission-control/navigation-roots", () => ({ openTerminalSession: vi.fn() }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({ useShellFlagLookup: () => (flag: string) => flag === "agents_mission_control" }));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => (flag: string) => flag === "agents_mission_control" }));
vi.mock("../../../shell/src/components/studio/use-web-studio-terminals", () => ({ openNewWebTerminal: hoisted.newWebTerminal }));
vi.mock("../../../desktop/src/renderer/src/features/studio/studio-actions", () => ({
  activateStudioTab: hoisted.activateTab, openNewStudioTerminal: hoisted.newStudioTerminal,
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("Web: the Board's New chat runs the shell's New Chat and shows Chat; New terminal starts a terminal", async () => {
  const { useCommandStore } = await import("../../../shell/src/stores/commands");
  useCommandStore.getState().register([{ id: "action:new-chat", label: "New Chat", group: "Actions", execute: hoisted.newChat }]);
  const unbind = studioHost.bind({ openTab: hoisted.openTab, openSettings: vi.fn() });
  try {
    const { AgentsWindow } = await import("../../../shell/src/components/agents/AgentsWindow");
    render(<AgentsWindow />);
    fireEvent.click(await screen.findByRole("tab", { name: /^Board/ }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(hoisted.newChat).toHaveBeenCalledOnce();
    expect(hoisted.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__chat__" }, { title: "Chat", focus: true });
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(hoisted.newWebTerminal).toHaveBeenCalledOnce();
  } finally { unbind(); useCommandStore.getState().unregister(["action:new-chat"]); }
});

it("Electron: the Board's New chat opens a draft Chat tab; New terminal starts a Studio terminal", async () => {
  const { useTabs } = await import("../../../desktop/src/renderer/src/stores/tabs");
  const { default: AgentsTab } = await import("../../../desktop/src/renderer/src/features/agents/AgentsTab");
  render(<AgentsTab />);
  fireEvent.click(await screen.findByRole("tab", { name: /^Board/ }));
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  // Electron stores Chat as its work tab on the chat route.
  const chat = useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId);
  expect(chat).toMatchObject({ kind: "work", workRoute: "chat", chatView: "draft" });
  expect(hoisted.activateTab).toHaveBeenCalledWith(useTabs.getState().activeTabId);
  fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
  expect(hoisted.newStudioTerminal).toHaveBeenCalledOnce();
});
