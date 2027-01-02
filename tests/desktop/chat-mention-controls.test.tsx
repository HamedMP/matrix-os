// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMentionControls, useChatMentionPermission } from "../../packages/ui/src/chat-agents/ChatMentionControls.js";
import { canAddChatMention, chatAgentAttribution, orderChatResources } from "../../packages/ui/src/chat-agents/mentions.js";
import type { ChatAgentClient } from "../../packages/ui/src/chat-agents/client.js";
const bot = { kind: "agent" as const, id: "bot_meeting01", label: "Meeting helper" };
const chat = { kind: "chat" as const, id: "chat_notes", label: "Meeting notes" };
const file = { kind: "file" as const, id: "file_notes", label: "notes.md" };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(cleanup);
it("keeps one Agent and three distinct Chats while preserving other resources", () => {
  expect(canAddChatMention([bot], { ...bot, id: "bot_other001" })).toBe(false);
  expect(canAddChatMention([bot], file)).toBe(true);
  expect(canAddChatMention([chat, { ...chat, id: "chat_second" }, { ...chat, id: "chat_third" }], { ...chat, id: "chat_fourth" })).toBe(false);
  expect(orderChatResources([file, chat, bot])).toEqual([bot, chat, file]);
});
it("allows supervised Agent requests and treats Full access as an explicit per-request choice", () => {
  const { result, rerender } = renderHook(({ scope, resources }) => useChatMentionPermission(scope, resources, "supervised"), {
    initialProps: { scope: "chat_one", resources: [bot] },
  });
  expect(result.current.confirmed).toBe(false);
  expect(result.current.permissionMode).toBe("supervised");
  act(() => result.current.confirm(true));
  expect(result.current.confirmed).toBe(true);
  expect(result.current.permissionMode).toBe("full_access");
  rerender({ scope: "chat_two", resources: [bot] });
  expect(result.current.confirmed).toBe(false);
  expect(result.current.permissionMode).toBe("supervised");
  act(() => result.current.confirm(true));
  rerender({ scope: "chat_two", resources: [] });
  expect(result.current.permissionMode).toBe("supervised");
  rerender({ scope: "chat_two", resources: [bot] });
  expect(result.current.confirmed).toBe(false);
  expect(result.current.permissionMode).toBe("supervised");
});
it("discards a one-time grant across client or base permission changes, even on return", () => {
  const first = {} as ChatAgentClient;
  const second = {} as ChatAgentClient;
  const { result, rerender } = renderHook(({ client, mode }) =>
    useChatMentionPermission("chat_one", [bot], mode, "request", client),
    { initialProps: { client: first, mode: "supervised" } });
  act(() => result.current.confirm(true));
  rerender({ client: second, mode: "supervised" });
  expect(result.current.permissionMode).toBe("supervised");
  rerender({ client: first, mode: "supervised" });
  expect(result.current.confirmed).toBe(false);
  act(() => result.current.confirm(true));
  rerender({ client: first, mode: "full_access" });
  expect(result.current.permissionMode).toBe("full_access");
  rerender({ client: first, mode: "supervised" });
  expect(result.current.permissionMode).toBe("supervised");
});
it("requires fresh consent when the selected Agent revision changes", () => {
  const { result, rerender } = renderHook(({ revision }) => useChatMentionPermission("chat_one", [{ ...bot, revision }], "supervised"), {
    initialProps: { revision: "1" },
  });
  act(() => result.current.confirm(true));
  expect(result.current.confirmed).toBe(true);
  rerender({ revision: "2" });
  expect(result.current.confirmed).toBe(false);
  expect(result.current.permissionMode).toBe("supervised");
  rerender({ revision: "1" });
  expect(result.current.confirmed).toBe(false);
});
it("keeps consent while editing one request and revokes it when a new draft replaces that request", () => {
  const { result, rerender } = renderHook(({ requestIdentity, text }) => {
    void text;
    return useChatMentionPermission("chat_one", [{ ...bot, revision: "1" }], "supervised", requestIdentity);
  }, { initialProps: { requestIdentity: 1, text: "First request" } });
  act(() => result.current.confirm(true));
  rerender({ requestIdentity: 1, text: "Edited first request" });
  expect(result.current.confirmed).toBe(true);
  rerender({ requestIdentity: 2, text: "Replacement request" });
  expect(result.current.confirmed).toBe(false);
  expect(result.current.permissionMode).toBe("supervised");
  rerender({ requestIdentity: 1, text: "First request" });
  expect(result.current.confirmed).toBe(false);
});
it("previews bounded Chat context with provenance without starting work", async () => {
  const client = { preview: vi.fn(async () => ({ chatId: chat.id, title: chat.label, throughSeq: 28, text: "Decisions: meet on Thursday.", truncated: true })) } as unknown as ChatAgentClient;
  render(<ChatMentionControls client={client} resources={[chat]} permissionMode="supervised" confirmed={false} onConfirm={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview Meeting notes" }));
  expect(await screen.findByText("Decisions: meet on Thursday.")).toBeTruthy();
  expect(screen.getByText(/through message 28/i)).toBeTruthy();
  expect(screen.getByText(/limited/i)).toBeTruthy();
  expect(client.preview).toHaveBeenCalledWith(chat.id);
});
it("keeps the context dialog styled when only native Web theme tokens exist", async () => {
  const client = { preview: vi.fn(async () => ({ chatId: chat.id, title: chat.label, throughSeq: 1, text: "", truncated: false })) } as unknown as ChatAgentClient;
  render(<ChatMentionControls client={client} resources={[chat]} permissionMode="supervised" confirmed={false} onConfirm={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview Meeting notes" }));
  await screen.findByText("No committed text in this Chat.");
  const content = screen.getByLabelText("Context from Meeting notes").firstElementChild as HTMLDivElement;
  expect(content.style.background).toBe("var(--bg-surface, var(--matrix-card, var(--card)))");
  expect(content.style.color).toBe("var(--text-primary, var(--matrix-card-fg, var(--foreground)))");
  expect(content.style.border).toContain("var(--border-default, var(--matrix-border, var(--border)))");
  expect(screen.getByText(/A fresh snapshot/).getAttribute("style")).toContain("var(--muted-foreground)");
  expect(screen.getByRole("button", { name: "Close preview" }).className).toContain("focus-visible:ring-[var(--ring,var(--accent,var(--matrix-accent,var(--matrix-ring))))]");
});
it("does not display raw preview errors", async () => {
  const client = { preview: vi.fn(async () => { throw new Error("/opt/private postgres secret"); }) } as unknown as ChatAgentClient;
  render(<ChatMentionControls client={client} resources={[chat]} permissionMode="supervised" confirmed={false} onConfirm={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview Meeting notes" }));
  expect((await screen.findByRole("alert")).textContent).not.toMatch(/private|postgres|secret/);
});
