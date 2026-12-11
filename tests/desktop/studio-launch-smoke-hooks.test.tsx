// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { canonicalChatRecord, createCanonicalChatWorkspaceClient, providerCatalog } from "./canonical-chat-workspace-test-utils";
import { setSharedComposerText } from "./shared-chat-composer-test-utils";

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
  vi.mocked(client.create).mockResolvedValue({ ...canonicalChatRecord, projectId: null });
  useConnection.setState({ status: "signed-in", userId: "owner_test", runtimeSlot: "primary", authGeneration: 1, platformHost: api.baseUrl, api: api as never });
  useTabs.setState({ tabs: [], activeTabId: null });
  try {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const root = screen.getByTestId("studio-root");
    const studio = within(root);
    const opener = studio.getByTestId("studio-new-menu");
    fireEvent.pointerDown(opener, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const portalId = opener.getAttribute("aria-controls");
    expect(portalId).toBeTruthy();
    const portal = document.getElementById(portalId!);
    expect(portal).toBeVisible();
    fireEvent.click(within(portal!).getByTestId("studio-new-chat"));
    const active = useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);
    expect(active).toMatchObject({ kind: "work", workRoute: "chat", chatView: "draft" });
    expect(active?.chatId).toBeUndefined();
    const initialEditor = await studio.findByTestId("studio-chat-composer");
    const areas = root.querySelectorAll<HTMLElement>("[data-chat-composer-area]");
    expect(areas).toHaveLength(1);
    expect(areas[0]).toBeVisible();
    const controls = within(areas[0]!.querySelector<HTMLElement>('[data-slot="shared-chat-composer"][data-studio-chat]')!);
    const composer = controls.getByTestId("studio-chat-composer");
    expect(composer).toBe(initialEditor);
    expect(composer).toBeVisible();
    expect(composer).toHaveAttribute("contenteditable", "true");
    expect(composer.textContent).toBe("");
    const send = controls.getByTestId("studio-chat-send");
    expect(send).toBe(controls.getByRole("button", { name: "Send" }));
    expect(send).toBeVisible();
    expect(send).toBeDisabled();
    expect(client.create).not.toHaveBeenCalled();
    await setSharedComposerText(composer, "Offline smoke fixture draft");
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(client.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.admitTurn).toHaveBeenCalledExactlyOnceWith(canonicalChatRecord.chat.id,
      expect.objectContaining({ parts: [{ type: "text", text: "Offline smoke fixture draft" }] }), { chatScope: "global" }));
  } finally {
    cleanup();
    useTabs.setState(previousTabs);
    useConnection.setState(previousConnection);
  }
});
