// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useGlobalShortcuts } from "@desktop/renderer/src/features/mission-control/shortcuts";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { onEvent } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import type { EventPayload } from "@desktop/shared/ipc-contract";

vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ value: null })),
  onEvent: vi.fn(() => () => {}),
}));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
  TabPane: ({ tab }: { tab: { kind: string; title: string } }) =>
    tab.kind === "terminal" ? <textarea aria-label={tab.title} className="xterm-helper-textarea" /> : null,
}));

function MountedStudio() {
  useGlobalShortcuts();
  return <DesktopStudioRoot onViewChange={vi.fn()} />;
}

let terminalNumber = 1;
const create = vi.fn(async () => {
  const tabId = "t" + ++terminalNumber;
  return { name: "tws_0123:" + tabId, subtitle: "New shell", workspaceId: "tws_0123", tabId, revision: 1, workspaceRevision: 1, cwd: "~" };
});
const createSession = useShellSessions.getState().create;

beforeEach(() => {
  vi.mocked(onEvent).mockClear();
  create.mockClear();
  terminalNumber = 1;
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useTabs.setState({ tabs: [], activeTabId: null });
  useConnection.setState({
    runtimeSlot: "primary",
    api: createApiClient({
      baseUrl: "https://fixture.invalid", getRuntimeSlot: () => "primary",
      fetchFn: async () => new Response(null, { status: 404 }),
    }),
  });
  useShellSessions.setState({ create });
});

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  useShellSessions.setState({ create: createSession });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const commands = [
  { code: "KeyN", key: "n", id: "tabs.new-context", tab: { kind: "work", workRoute: "chat", chatView: "draft" } },
  { code: "KeyT", key: "t", id: "tabs.new", tab: { kind: "terminal", sessionName: "tws_0123:t2" } },
] as const;

it.each(commands)("routes $id from Electron's menu into the current Library place", async ({ id, tab }) => {
  useTabs.getState().openTab({ kind: "terminal", title: "Existing shell", sessionName: "tws_0123:t1" });
  render(<MountedStudio />);
  const input = screen.getByRole("textbox", { name: "Existing shell" });
  input.focus();
  expect(input).toHaveFocus();
  expect(screen.getByRole("button", { name: "All computers", exact: true })).toHaveAttribute("aria-current", "page");
  const receive = vi.mocked(onEvent).mock.calls.find(([channel]) => channel === "shortcut:action")?.[1] as
    ((message: EventPayload<"shortcut:action">) => void) | undefined;
  expect(receive).toBeDefined();
  const dispatched: Event[] = [];
  const capture = (event: Event) => dispatched.push(event);
  window.addEventListener("studio-library-command", capture, true);
  try {
    await act(async () => { receive!({ id, phase: "down" }); });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.defaultPrevented).toBe(true);
    const { tabs, activeTabId } = useTabs.getState();
    expect(tabs.find(candidate => candidate.id === activeTabId)).toMatchObject(tab);
    expect(tabs).toHaveLength(2);
    expect(create).toHaveBeenCalledTimes(id === "tabs.new" ? 1 : 0);
  } finally {
    window.removeEventListener("studio-library-command", capture, true);
  }
});

it.each(commands)("routes DOM $code with a terminal focused and from an open Library flyout", async ({ code, key, id, tab }) => {
  useTabs.getState().openTab({ kind: "terminal", title: "Existing shell", sessionName: "tws_0123:t1" });
  render(<MountedStudio />);
  const input = screen.getByRole("textbox", { name: "Existing shell" });
  input.focus();
  expect(input).toHaveFocus();
  const press = async (target: HTMLElement) => {
    await act(async () => { fireEvent.keyDown(target, { code, key, metaKey: true }); });
    const { tabs, activeTabId } = useTabs.getState();
    expect(tabs.find(candidate => candidate.id === activeTabId)).toMatchObject(tab);
  };
  await press(input);

  fireEvent.click(screen.getByRole("button", { name: "Studio settings", exact: true }));
  const settings = await screen.findByRole("dialog", { name: "Studio settings" });
  const control = within(settings).getByRole("button", { name: "Shortcuts", exact: true });
  await act(async () => { fireEvent.keyDown(control, { code, key, metaKey: true }); });
  expect(screen.queryByRole("dialog", { name: "Studio settings" })).toBeNull();
  const { tabs, activeTabId } = useTabs.getState();
  expect(tabs.find(candidate => candidate.id === activeTabId)).toMatchObject(
    id === "tabs.new" ? { kind: "terminal", sessionName: "tws_0123:t3" } : tab,
  );
  expect(tabs).toHaveLength(3);
  expect(create).toHaveBeenCalledTimes(id === "tabs.new" ? 2 : 0);
});
