// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma L11.1 Archived as a Web Studio tab: WebArchivedStudioPage composes the Studio Archived page with the Web
// Chat's own archive client (the ChatState in context), the owner's projects, and Open-after-restore into the Chat tab.
const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [{ id: "project_alpha", slug: "alpha", name: "matrix-os" }], loading: false, error: false, retry: () => {} }),
}));
const { WebArchivedStudioPage } = await import("../../shell/src/components/chat/WebArchivedStudioPage");
const { ChatProvider } = await import("../../shell/src/stores/chat-context");
const { useWindowManager } = await import("../../shell/src/hooks/useWindowManager");

const archived = { chat: { id: "chat_archive", title: "Archived design", lifecycle: "archived", revision: 3, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, projectId: "project_alpha" };

function chatState() {
  const archiveClient = {
    list: vi.fn(async () => ({ items: [archived] })), search: vi.fn(async () => ({ items: [archived] })),
    updateLifecycle: vi.fn(async () => ({ ...archived, chat: { ...archived.chat, revision: 4, lifecycle: "active" } })), delete: vi.fn(async () => ({})),
  };
  return { archiveClient, authorityKey: "owner:primary", switchConversation: vi.fn() } as unknown as ChatState & { archiveClient: typeof archiveClient };
}

beforeEach(() => {
  flag.value = true;
  useWindowManager.setState({ windows: [] } as never);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

describe("WebArchivedStudioPage (Figma L11.1)", () => {
  // Fault: the tab page lost the Web Chat's archive client or its project labels.
  it("lists the Web Chat's archived chats in the Studio page with their project", async () => {
    const chat = chatState();
    render(<ChatProvider value={chat}><WebArchivedStudioPage /></ChatProvider>);
    expect(await screen.findByRole("heading", { name: "Archived" })).toBeInTheDocument();
    expect(await screen.findByText(/Chat · matrix-os/)).toBeInTheDocument();
    expect(chat.archiveClient.list).toHaveBeenCalledWith(expect.objectContaining({ lifecycle: "archived" }));
    expect(within(screen.getByRole("tablist", { name: "Archived kinds" })).getByRole("tab", { name: /^All/ })).toHaveAttribute("aria-selected", "true");
  });

  // Fault: kindFilter from the tab ref did not choose the kind.
  it("selects the kind the tab asks for", async () => {
    render(<ChatProvider value={chatState()}><WebArchivedStudioPage kindFilter="chats" /></ChatProvider>);
    const kinds = await screen.findByRole("tablist", { name: "Archived kinds" });
    expect(within(kinds).getByRole("tab", { name: /^Chats/ })).toHaveAttribute("aria-selected", "true");
  });

  // Fault: Restore did not go through the Web client, or Open did not reach the restored chat.
  it("restores through the Web archive client and opens the chat in the Chat tab", async () => {
    const chat = chatState();
    render(<ChatProvider value={chat}><WebArchivedStudioPage /></ChatProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Restore Archived design" }));
    await waitFor(() => expect(chat.archiveClient.updateLifecycle).toHaveBeenCalledWith("chat_archive", { baseRevision: 3, lifecycle: "active" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    expect(chat.switchConversation).toHaveBeenCalledWith("chat_archive");
    expect(useWindowManager.getState().windows.some((win) => win.path === "__chat__")).toBe(true);
  });

  it("renders nothing without a Web Chat archive client", () => {
    const { container } = render(<ChatProvider value={{} as ChatState}><WebArchivedStudioPage /></ChatProvider>);
    expect(container).toBeEmptyDOMElement();
  });
});
