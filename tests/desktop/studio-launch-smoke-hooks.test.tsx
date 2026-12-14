// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { canonicalChatRecord, createCanonicalChatWorkspaceClient, providerCatalog, snapshot } from "./canonical-chat-workspace-test-utils";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => undefined) }));
vi.mock("@desktop/renderer/src/lib/canonical-chat-client", async (load) => ({
  ...(await load<object>()), createCanonicalChatClient: () => client,
}));
vi.mock("@desktop/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));

const client = createCanonicalChatWorkspaceClient();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens an actual Electron Studio draft and sends through the named controls", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const previousConnection = useConnection.getState();
  const previousTabs = useTabs.getState();
  const api = {
    baseUrl: "https://fixture.invalid", forRuntime: () => api, forSession: () => api,
    get: vi.fn(async (path: string) => path.startsWith("/api/chat-providers?") ? providerCatalog : {}),
    post: vi.fn(async () => ({})),
    openStream: vi.fn(async () => new Response(null, { status: 503 })),
  };
  const record = { ...canonicalChatRecord, projectId: null };
  vi.mocked(client.create).mockResolvedValue(record);
  vi.mocked(client.admitTurn).mockImplementation(async (_chatId, input) => ({
    record, admission: "accepted", turn: { ...snapshot.turns[0]!, clientRequestId: input.clientRequestId },
    message: snapshot.messages[0]!, run: snapshot.runs[0]!,
  }));
  useConnection.setState({ status: "signed-in", userId: "owner_test", runtimeSlot: "primary", authGeneration: 1, platformHost: api.baseUrl, api: api as never });
  useTabs.setState({ tabs: [], activeTabId: null });
  try {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const root = screen.getByTestId("studio-root");
    const studio = within(root);
    const library = within(studio.getByRole("complementary", { name: "Library" }));
    fireEvent.click(library.getByRole("button", { name: /^New chat/ }));
    const active = useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);
    expect(active).toMatchObject({ kind: "work", workRoute: "chat", chatView: "draft" });
    expect(active?.chatId).toBeUndefined();
    const draft = within(await studio.findByRole("region", { name: "New chat" }));
    const composer = draft.getByRole("textbox", { name: "Ask anything" });
    const send = draft.getByRole("button", { name: "Send" });
    expect(composer).toHaveFocus();
    expect(composer).toHaveValue("");
    expect(send).toBeVisible();
    expect(send).toBeDisabled();
    expect(client.create).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: "Offline smoke fixture draft" } });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(client.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.admitTurn).toHaveBeenCalledExactlyOnceWith(canonicalChatRecord.chat.id,
      expect.objectContaining({ parts: [{ type: "text", text: "Offline smoke fixture draft" }] }), { chatScope: "global" }));
    await waitFor(() => expect(useTabs.getState().tabs.find(({ id }) => id === active?.id)).toMatchObject({
      chatId: canonicalChatRecord.chat.id, chatView: "conversation",
    }));
  } finally {
    cleanup();
    useTabs.setState(previousTabs);
    useConnection.setState(previousConnection);
  }
});
