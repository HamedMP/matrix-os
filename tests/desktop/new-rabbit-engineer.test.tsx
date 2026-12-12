// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Command } from "cmdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { studioCommands } from "@matrix-os/ui/studio";
import "@desktop/renderer/src/features/studio-registrations";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { StudioPaletteGroup } from "@desktop/renderer/src/features/studio/StudioPaletteGroup";
import { closeStudioTab, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { clientFixture } from "./chat-agents-fixture";

const controls = vi.hoisted(() => ({ rabbit: true, toast: vi.fn() }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ value: null })),
  onEvent: vi.fn(() => () => undefined),
}));
vi.mock("sonner", () => ({ toast: { error: controls.toast } }));
vi.mock("@desktop/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => ({ subscribe: (flag: string, callback: (enabled: boolean) => void) => {
    callback(flag === "studio_v2" || (flag === "studio_v2_rabbits" && controls.rabbit));
    return () => undefined;
  } }),
}));

function connect() {
  const fixture = clientFixture({ matrix: true });
  const readCatalog = async () => {
    const catalog = structuredClone(await fixture.catalog());
    catalog.drivers.push({ ...catalog.drivers[0]!, kind: "matrix_pi", displayName: "Matrix AI" });
    return catalog;
  };
  const fetchFn = vi.fn<typeof fetch>(async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/chat-agents") return Response.json(await fixture.list());
    if (path === "/api/chat-agents/recipe-catalog") return Response.json(await fixture.recipeCatalog());
    if (path === "/api/chat-agents/bot-recipes") return Response.json({ recipes: [] });
    if (path === "/api/chat-providers") return Response.json(await readCatalog());
    if (path === "/api/chat-navigation") return Response.json({ version: 1, truncated: false, items: [] });
    if (path === "/api/workspace/projects") return Response.json({ projects: [] });
    if (path === "/api/integrations") return Response.json(await fixture.integrations());
    return Response.json({ error: "Fixture has no response for this route" }, { status: 501 });
  });
  const api = createApiClient({ baseUrl: "https://fixture.invalid", getRuntimeSlot: () => "primary", fetchFn });
  useConnection.setState({ status: "signed-in", userId: "owner_studio_fixture", api, runtimeSlot: "primary", authGeneration: 7 });
  return fetchFn;
}
function App({ run = (action: () => void) => action() }: { run?: (action: () => void) => void }) {
  return <><DesktopStudioRoot onViewChange={vi.fn()} /><Command><Command.List><StudioPaletteGroup run={run} /></Command.List></Command></>;
}
const newRabbit = () => screen.getByRole("option", { name: /New rabbit/ });
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  controls.rabbit = true;
  controls.toast.mockClear();
});
afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  useStudioTabsView.setState(useStudioTabsView.getInitialState(), true);
  useDesktopStudioGate.setState({ shell: null });
  vi.unstubAllGlobals();
});

it("reopens the same hidden owner Work tab without changing its route or position, creating setup, or using the app broker", async () => {
  const fetchFn = connect();
  useDesktopStudioGate.setState({ shell: true });
  useTabs.getState().openTab({ kind: "app", title: "First sibling", appIdentity: "first" });
  const chatId = "chat_fixture_owner";
  const id = useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
  const sibling = useTabs.getState().openTabInstance({ kind: "chat", title: "Second Chat", chatView: "draft", closable: true });
  const order = useTabs.getState().tabs.map(tab => tab.id);
  useTabs.getState().focusTab(id);
  render(<App />);
  expect(screen.getAllByRole("option", { name: /New rabbit/ })).toHaveLength(1);
  act(() => {
    closeStudioTab(id);
    expect(useStudioTabsView.getState().hidden).toContain(id);
    fireEvent.click(newRabbit());
  });
  expect(useStudioTabsView.getState().hidden).not.toContain(id);
  expect(useTabs.getState().activeTabId).toBe(id);
  expect(useTabs.getState().tabs.map(tab => tab.id)).toEqual(order);
  expect(useTabs.getState().tabs.find(tab => tab.id === id)?.chatId).toBe(chatId);
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Start from scratch" })).disabled).toBe(false);
  expect(document.querySelector(`[aria-labelledby="st-tab-${sibling}"] [data-agent-surface="recipes"]`)).toBeNull();
  expect(fetchFn.mock.calls.filter(([url, init]) => init?.method === "POST" && new URL(String(url)).pathname.startsWith("/api/chats"))).toEqual([]);
  expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "app:open-chat-complete")).toEqual([]);
});

it.each([{ runtimeSlot: "replaced-slot" }, { authGeneration: 8 }])("discards a held Electron intent after connection change %j", changes => {
  connect();
  useDesktopStudioGate.setState({ shell: true });
  render(<App run={action => { action(); useConnection.setState(changes); }} />);
  fireEvent.click(newRabbit());
  expect(screen.queryByRole("region", { name: "Agent recipes" })).toBeNull();
});

it("uses the optional Studio gate and refuses a native host without the signed-in owner", () => {
  render(<App />);
  expect(screen.queryByRole("option", { name: /New rabbit/ })).toBeNull();
  act(() => useDesktopStudioGate.setState({ shell: true }));
  expect(studioCommands.get("rabbits.new")?.flag).toBe("studio_v2_rabbits");
  fireEvent.click(newRabbit());
  expect(controls.toast).toHaveBeenCalled();
  expect(useTabs.getState().tabs).toHaveLength(0);
});

it("keeps the existing Electron setup composer and its unsent text when New rabbit is repeated", async () => {
  const fetchFn = connect();
  useDesktopStudioGate.setState({ shell: true });
  render(<App />);
  fireEvent.click(newRabbit());
  fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message about this agent" });
  await waitFor(() => expect(composer.disabled).toBe(false));
  fireEvent.change(composer, { target: { value: "Prepare my private weekly report." } });
  expect(composer.value).toBe("Prepare my private weekly report.");
  fireEvent.click(newRabbit());
  expect(screen.getByRole("textbox", { name: "Message about this agent" })).toBe(composer);
  expect(composer.value).toBe("Prepare my private weekly report.");
  expect(fetchFn.mock.calls.filter(([url, init]) => init?.method === "POST" && new URL(String(url)).pathname === "/api/chats")).toHaveLength(1);
});
