// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsFixtureStore, FIXTURE_COMPUTERS } from "../../../packages/ui/src/agents/agents-fixture";
import { approvalShortcutHint, registerRunningCommands } from "../../../packages/ui/src/agents/running-commands";
import { NEW_AGENT_SESSION_SHORTCUT, shortcutEntries, studioCommandForEvent } from "../../../packages/ui/src/studio/model/shortcuts";
import { formatShortcut } from "../../../packages/ui/src/studio/primitives/primitive-model";
import { createActions, studioCommands } from "../../../packages/ui/src/studio/registry/registries";
import { useNewMenuSections } from "../../../packages/ui/src/studio/shell/NewMenu";
import { ShortcutSheet } from "../../../packages/ui/src/studio/shell/ShortcutSheet";
import { TabBar } from "../../../packages/ui/src/studio/shell/TabBar";
import { useStudioChordKeys } from "../../../packages/ui/src/studio/shell/use-studio-chord-keys";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

afterEach(() => { cleanup(); createActions.clear(); studioCommands.clear(); });

it("opens the task picker from the first New menu group or the registered shortcut", async () => {
  const store = createAgentsFixtureStore();
  const launches = FIXTURE_COMPUTERS.map(({ id }) => vi.spyOn(store.clientFor(id)!, "spawn"));
  const opened = vi.fn();
  const newChat = vi.fn();
  const newTerminal = vi.fn();
  const onBack = vi.fn();
  const onOpen = vi.fn();
  const onTab = vi.fn();
  function Host() {
    const sections = useNewMenuSections({
      isFlagOn: () => true,
      newChat: { run: newChat, shortcut: "Alt+Shift+N" },
      newTerminal: { run: newTerminal, shortcut: "Alt+Shift+T" },
    });
    return <TabBar tabs={[]} activeId={null} onActivate={onTab} onClose={onTab} newMenu={sections} />;
  }
  try {
    registerRunningCommands(() => store, opened);
    registerRunningCommands(() => store, opened);
    const host = render(<Host />);
    fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
    const menu = within(await screen.findByRole("menu"));
    const items = menu.getAllByRole("menuitem");
    expect(items.map((item) => item.querySelector(".st-menu-item-label")?.textContent)).toEqual([
      "New chat", "New terminal", "New agent session",
    ]);
    expect(items[0]).toHaveTextContent(formatShortcut("Alt+Shift+N"));
    expect(items[1]).toHaveTextContent(formatShortcut("Alt+Shift+T"));
    const mac = /mac/i.test(navigator.platform);
    expect(items[2]).toHaveTextContent(mac ? "⌘⇧N" : "Ctrl+Alt+Shift+N");
    expect(createActions.get("new-agent-session")).toMatchObject({ group: "start", flag: "studio_v2_agents", shortcut: NEW_AGENT_SESSION_SHORTCUT });
    expect(studioCommands.get("agents.new-session")).toMatchObject({ flag: "studio_v2_agents", shortcut: NEW_AGENT_SESSION_SHORTCUT });
    await act(async () => { fireEvent.click(items[2]!); });
    host.rerender(<><Host /><AgentsPage store={store} device="test" onOpen={onOpen} onBack={onBack} /></>);
    const dialog = within(await screen.findByRole("dialog", { name: "New task" }));
    expect(opened).toHaveBeenCalledOnce();
    expect(store.runningCommand?.current()).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull();
    const command = studioCommandForEvent({ key: "N", code: "KeyN", ctrlKey: true, shiftKey: true, altKey: true, metaKey: false },
      studioCommands.list(), (flag) => flag === "studio_v2_agents", false);
    expect(command?.id).toBe("agents.new-session");
    act(() => command?.run());
    expect(await screen.findByRole("dialog", { name: "New task" })).toBeVisible();
    expect(opened).toHaveBeenCalledTimes(2);
    for (const launch of launches) expect(launch).not.toHaveBeenCalled();
    expect(newChat).not.toHaveBeenCalled();
    expect(newTerminal).not.toHaveBeenCalled();
  } finally { store.stop(); }
});

it.each([
  { mac: true, ctrlKey: false, altKey: false, metaKey: true, shortcut: "Mod+Shift+I" },
  { mac: false, ctrlKey: true, altKey: true, metaKey: false, shortcut: "Ctrl+Alt+Shift+I" },
])("opens all Agents Activity through the Attention shortcut on mac=$mac", async ({ mac, ctrlKey, altKey, metaKey, shortcut }) => {
  const store = createAgentsFixtureStore();
  const opened = vi.fn();
  const event = { key: "I", code: "KeyI", ctrlKey, altKey, metaKey, shiftKey: true };
  const isFlagOn = (flag: string) => flag === "studio_v2_agents";
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(mac ? "MacIntel" : "Linux x86_64");
  function HostKeys() {
    useStudioChordKeys({ isFlagOn, sidebar: vi.fn(), rightPanel: vi.fn(), view: vi.fn() });
    return null;
  }
  try {
    registerRunningCommands(() => store, opened);
    expect(studioCommandForEvent(event, studioCommands.list(), () => false, mac)).toBeNull();
    const command = studioCommandForEvent(event, studioCommands.list(), isFlagOn, mac);
    expect(command?.id).toBe("agents.activity");
    expect(shortcutEntries(studioCommands.list(), "", [], mac)).toContainEqual({
      id: "agents.activity", title: "Activity", group: "Attention", shortcut,
    });
    const host = render(<HostKeys />);
    fireEvent.keyDown(document.body, event);
    expect(opened).toHaveBeenCalledOnce();
    host.rerender(<><HostKeys /><AgentsPage store={store} device="test" onOpen={vi.fn()} onBack={vi.fn()} /></>);
    expect(await screen.findByRole("tab", { name: /Activity/, selected: true })).toBeVisible();
    expect(store.runningCommand?.current()).toBeNull();
    act(() => store.runningCommand?.select("needs-you"));
    expect(screen.getByRole("button", { name: "Clear filter" })).toBeVisible();
    fireEvent.keyDown(document.body, event);
    expect(screen.queryByRole("button", { name: "Clear filter" })).toBeNull();
    const approvalEvent = { key: "Enter", code: "Enter", ctrlKey: !mac, altKey: false, metaKey: mac, shiftKey: false };
    expect(studioCommandForEvent(approvalEvent, studioCommands.list(), isFlagOn, mac)).toBeNull();
    host.rerender(<ShortcutSheet open onClose={vi.fn()} isFlagOn={isFlagOn} hostShortcuts={[approvalShortcutHint()]} />);
    const attention = within(screen.getByRole("region", { name: "Attention" }));
    expect(attention.getByText("Activity")).toBeVisible();
    expect([...attention.getByText("Approve").closest(".st-shortcut-row")!.querySelectorAll("kbd")].map(key => key.textContent))
      .toEqual(mac ? ["⌘", "↵"] : ["Ctrl", "Enter"]);
  } finally { platform.mockRestore(); store.stop(); }
});
