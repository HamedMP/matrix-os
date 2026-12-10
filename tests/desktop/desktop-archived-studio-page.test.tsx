// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Figma L11.1 Archived as an Electron Studio tab: DesktopArchivedStudioPage composes the Studio Archived page with the
// Work surface's canonical Chat client (or this window's own), the board's projects, and Open-after-restore into a
// Chat tab.
const archive = vi.hoisted(() => {
  const archived = { chat: { id: "chat_archive", title: "Archived design", lifecycle: "archived", revision: 3, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, projectId: "project_alpha" };
  return {
    archived,
    client: {
      list: vi.fn(async () => ({ items: [archived] })), search: vi.fn(async () => ({ items: [archived] })),
      updateLifecycle: vi.fn(async () => ({ ...archived, chat: { ...archived.chat, revision: 4, lifecycle: "active" } })), delete: vi.fn(async () => ({})),
    },
  };
});
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("../../desktop/src/renderer/src/lib/canonical-chat-client", async (original) => ({
  ...await original<typeof import("../../desktop/src/renderer/src/lib/canonical-chat-client")>(),
  createCanonicalChatClient: () => archive.client,
}));
const { DesktopArchivedStudioPage } = await import("../../desktop/src/renderer/src/features/chat/DesktopArchivedStudioPage");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useBoard } = await import("../../desktop/src/renderer/src/stores/board");
const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");

beforeEach(() => {
  for (const fn of Object.values(archive.client)) fn.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  useConnection.setState({ api: {}, userId: "user_1", runtimeSlot: "primary", authGeneration: 1 } as never);
  useBoard.setState({ projects: [{ id: "project_alpha", slug: "alpha", name: "matrix-os" }] } as never);
});
afterEach(cleanup);

describe("DesktopArchivedStudioPage (Figma L11.1)", () => {
  // Fault: the tab page lost the canonical Chat client or the board's project labels.
  it("lists archived chats through the canonical Chat client with their project", async () => {
    render(<DesktopArchivedStudioPage />);
    expect(await screen.findByRole("heading", { name: "Archived" })).toBeInTheDocument();
    expect(await screen.findByText(/Chat · matrix-os/)).toBeInTheDocument();
    expect(archive.client.list).toHaveBeenCalledWith(expect.objectContaining({ lifecycle: "archived" }));
  });

  // Fault: kindFilter from the tab ref did not choose the kind.
  it("selects the kind the tab asks for", async () => {
    render(<DesktopArchivedStudioPage kindFilter="chats" />);
    const kinds = await screen.findByRole("tablist", { name: "Archived kinds" });
    expect(within(kinds).getByRole("tab", { name: /^Chats/ })).toHaveAttribute("aria-selected", "true");
  });

  // Fault: Restore did not go through the client, or Open did not open the restored chat.
  it("restores and opens the restored chat in a Chat tab", async () => {
    render(<DesktopArchivedStudioPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Restore Archived design" }));
    await waitFor(() => expect(archive.client.updateLifecycle).toHaveBeenCalledWith("chat_archive", { baseRevision: 3, lifecycle: "active" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    const opened = useTabs.getState().tabs.find((tab) => tab.chatId === "chat_archive");
    expect(opened).toMatchObject({ chatView: "conversation" });
    expect(useTabs.getState().activeTabId).toBe(opened!.id);
  });
});
