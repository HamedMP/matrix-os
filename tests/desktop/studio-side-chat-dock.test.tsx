// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockSharedComposerPopoverLayout } from "./shared-chat-composer-test-utils";

// Figma 5.12 `3067:22235` on Electron Desktop: "Fork side chat" (turn menu) and /btw open the side chat as a docked,
// full-height right panel of the chat workspace (beside the chat surface, like its other right panels), never a card
// floating above the composer. × and Escape close it.
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { CanonicalChatWorkspace } = await import("../../desktop/src/renderer/src/features/chat/CanonicalChatWorkspace");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { canonicalChatRecord, createCanonicalChatWorkspaceClient, providerCatalog, snapshot } = await import("./canonical-chat-workspace-test-utils");

const chatId = canonicalChatRecord.chat.id;

function workspace() {
  let forkedFrom: { seq: number; turn: number } | undefined;
  const pending = () => new Promise<never>(() => {});
  const side = () => ({ threadId: `side_${"b".repeat(32)}`, messages: [], ...(forkedFrom ? { forkedFrom } : {}) });
  const api = {
    baseUrl: "https://matrix.test",
    get: vi.fn((path: string) => path.endsWith("/rewinds/latest") ? Promise.resolve({ latest: null })
      : path === `/api/chats/${chatId}/side-chat` ? Promise.resolve(side()) : pending()),
    post: vi.fn((path: string, body?: { forkedFromMessageId?: string | null }) => {
      if (path !== `/api/chats/${chatId}/side-chat`) return pending();
      forkedFrom = body?.forkedFromMessageId ? { seq: 1, turn: 1 } : undefined;
      return Promise.resolve(side());
    }),
    patch: vi.fn(pending), put: vi.fn(pending), delete: vi.fn(pending), putBytes: vi.fn(pending),
  } as never;
  const client = createCanonicalChatWorkspaceClient();
  const view = render(<CanonicalChatWorkspace api={api} client={client} projectId="matrix-os" projectLabel="Matrix OS" initialChatId={chatId}
    initialView="conversation" active catalog={providerCatalog} />);
  return view;
}

async function forkSideChat() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "Turn actions" }), { key: "Enter" });
  fireEvent.click(within(screen.getByRole("menu", { name: "Turn actions" })).getByRole("menuitem", { name: /Fork side chat/ }));
  return screen.findByRole("complementary", { name: "Side chat" });
}

let restoreLayout: () => void = () => {};
beforeEach(() => {
  restoreLayout = mockSharedComposerPopoverLayout();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId } as never);
  window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as never;
});
afterEach(() => { cleanup(); restoreLayout(); vi.unstubAllGlobals(); });

describe("Electron Studio Chat side chat dock (Figma 5.12)", () => {
  // Fault (QA): the side chat floated over the chat as a "/btw side chat" card above the composer.
  it("docks Fork side chat as a right panel of the chat workspace, headed with the fork turn once", async () => {
    workspace();
    const panel = await forkSideChat();
    const root = document.querySelector('[data-slot="canonical-chat-workspace"]')!;
    expect(panel.parentElement).toBe(root);
    expect(panel).toHaveAttribute("data-placement", "docked-right");
    // Fault (QA 512c): the dock shrank below the header's width. Figma's side chat is a 360 px panel that the chat
    // surface makes room for, with a one-line header.
    expect(panel.style.width).toBe("360px");
    expect(panel.style.minWidth).toBe("320px");
    expect(panel.className).not.toMatch(/max-w-\[/);
    expect(within(panel).getByTestId("side-chat-head").className).toContain("whitespace-nowrap");
    expect(panel.closest('[data-slot="shared-chat-composer"]')).toBeNull();
    const header = within(panel).getByTestId("side-chat-head");
    await waitFor(() => expect(within(header).getByText("forked from turn 1")).toBeInTheDocument());
    expect(within(header).getByText("Side chat")).toBeInTheDocument();
    expect(within(panel).getByText("Reads the main run; never interrupts it.")).toBeInTheDocument();
    expect(within(panel).getByPlaceholderText("Ask on the side…")).toBeInTheDocument();
    expect(screen.queryByText("/btw side chat")).toBeNull();
    expect(screen.queryByText(/Ask about this chat/)).toBeNull();
  });

  it("closes with × and with Escape from inside the panel", async () => {
    workspace();
    let panel = await forkSideChat();
    fireEvent.click(within(panel).getByRole("button", { name: "Close side chat" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Side chat" })).toBeNull());

    panel = await forkSideChat();
    fireEvent.keyDown(within(panel).getByRole("textbox", { name: "Ask side chat" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Side chat" })).toBeNull());
  });
});
