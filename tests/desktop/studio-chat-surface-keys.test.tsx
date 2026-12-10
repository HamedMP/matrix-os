// @vitest-environment jsdom
// Outcome (Figma 3b.12) on Electron Desktop's Studio Chat: the focused Chat composer's keys work and the shortcut sheet
// lists them. Esc stops the active run, an open model picker closes on Esc before any run is stopped, and ⌘⇧M (the
// Herdr form Ctrl+Alt+Shift+M off macOS, as in jsdom) opens the model picker. A Chat that is not the active tab binds
// and lists nothing. Faults: Esc doing nothing or stopping a run behind an open menu, the key or sheet entry missing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockSharedComposerPopoverLayout } from "./shared-chat-composer-test-utils";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { CanonicalChatWorkspace } = await import("../../desktop/src/renderer/src/features/chat/CanonicalChatWorkspace");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useChatSurfaceCommands } = await import("../../packages/ui/src/chat/chat-surface-commands");
const { studioCommands } = await import("../../packages/ui/src/studio/index");
const { createCanonicalChatWorkspaceClient, canonicalChatRecord } = await import("./canonical-chat-workspace-test-utils");

const { snapshot, providerCatalog } = createCanonicalChatFixture("running");

function HostCommands() {
  useChatSurfaceCommands();
  return null;
}

function workspace() {
  const client = createCanonicalChatWorkspaceClient();
  const record = { ...canonicalChatRecord, chat: { ...canonicalChatRecord.chat, id: snapshot.chat.id },
    activeRun: snapshot.chat.activeRun, providerBinding: snapshot.chat.providerBinding };
  vi.mocked(client.list).mockResolvedValue({ items: [record] } as never);
  vi.mocked(client.getDetail).mockResolvedValue({ record, messages: snapshot.messages, turns: snapshot.turns, runs: snapshot.runs, activities: snapshot.activities } as never);
  vi.mocked(client.cancelRun).mockResolvedValue({ cancellation: "aborted" } as never);
  const pending = () => new Promise<never>(() => {});
  const api = { baseUrl: "https://matrix.test", get: vi.fn(pending), post: vi.fn(pending), patch: vi.fn(pending), put: vi.fn(pending),
    delete: vi.fn(pending), putBytes: vi.fn(pending) } as never;
  const tree = (active: boolean) => <><HostCommands /><CanonicalChatWorkspace api={api} client={client} projectId="matrix-os" projectLabel="Matrix OS"
    initialChatId={snapshot.chat.id} initialView="conversation" active={active} catalog={providerCatalog} /></>;
  const view = render(tree(true));
  return Object.assign(client, { deactivate: () => view.rerender(tree(false)) });
}

const editor = () => screen.getByRole("textbox", { name: "Reply to chat", hidden: true });
const modelPickerKey = { key: "M", code: "KeyM", ctrlKey: true, altKey: true, shiftKey: true };

let restoreLayout: () => void = () => {};
beforeEach(() => {
  restoreLayout = mockSharedComposerPopoverLayout();
  // The picker opens on request only when its trigger is laid out; jsdom lays nothing out.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 24, 24)] as unknown as DOMRectList);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId } as never);
  window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as never;
});
afterEach(() => { cleanup(); restoreLayout(); vi.unstubAllGlobals(); vi.restoreAllMocks(); studioCommands.clear(); });

describe("Electron Studio Chat keys (Figma 3b.12)", () => {
  it("Esc in the composer stops the active run", async () => {
    const client = workspace();
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.keyDown(editor(), { key: "Escape" });
    await waitFor(() => expect(client.cancelRun).toHaveBeenCalledOnce());
    expect(vi.mocked(client.cancelRun).mock.calls[0]![1]).toBe(snapshot.chat.activeRun!.runId);
  });

  it("the model picker key opens the picker; Esc then closes it and never stops the run", async () => {
    const client = workspace();
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.keyDown(editor(), modelPickerKey);
    const heading = await screen.findByRole("heading", { name: "Choose model" });
    fireEvent.keyDown(heading, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose model" })).toBeNull());
    expect(client.cancelRun).not.toHaveBeenCalled();
  });

  it("lists the Chat keys while the Chat is the active tab, and binds and lists nothing once another tab is", async () => {
    const client = workspace();
    await screen.findByRole("button", { name: "Stop" });
    expect(["chat.stop", "chat.model-picker", "chat.mention"].map((id) => studioCommands.get(id)?.shortcut)).toEqual(["Escape", "Mod+Shift+M", "@"]);
    client.deactivate();
    expect(studioCommands.get("chat.stop")).toBeUndefined();
    fireEvent.keyDown(editor(), { key: "Escape" });
    fireEvent.keyDown(editor(), modelPickerKey);
    expect(screen.queryByRole("heading", { name: "Choose model" })).toBeNull();
    expect(client.cancelRun).not.toHaveBeenCalled();
  });
});
