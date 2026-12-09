// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { MemoryRememberedNotices } from "../../../packages/ui/src/chat/MemoryRememberedNotices.js";
import { createMemoryClient } from "../../../packages/ui/src/memory/memory-client.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
beforeEach(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterEach(async () => { cleanup(); await h?.destroy(); });

const fromChat = (chatId: string) => ({ kind: "chat" as const, ref: chatId, label: "Plan my week" });

// Fault (silent learning): a fact learned in this chat is stored without the owner seeing it in the chat.
it("shows what this chat taught Matrix, once, with Undo for facts and Keep for suggestions", async () => {
  const fact = await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source: fromChat("chat_here"), state: "active" });
  const guess = await memory.remember(h.owner(), { content: "Might live in Oslo", kind: "fact", source: fromChat("chat_here"), state: "suggested" });
  await memory.remember(h.owner(), { content: "From another chat", kind: "fact", source: fromChat("chat_other"), state: "active" });
  const old = await memory.remember(h.owner(), { content: "Learned yesterday", kind: "fact", source: fromChat("chat_here"), state: "active" });
  await sql`UPDATE memory_items SET created_at = now() - interval '1 day' WHERE id = ${old.item.id}`.execute(h.fixture.db);
  render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_here" refreshKey={1} />);
  expect(await screen.findByText("Remembered: “Prefers short answers”")).toBeTruthy();
  expect(screen.getByText("Matrix suggests remembering: “Might live in Oslo”")).toBeTruthy();
  expect(screen.queryByText(/From another chat|Learned yesterday/)).toBeNull();
  fireEvent.click(screen.getByText("Undo"));
  await waitFor(() => expect(screen.queryByText("Remembered: “Prefers short answers”")).toBeNull());
  expect((await memory.list(h.owner(), {})).items.map((item) => item.id)).not.toContain(fact.item.id);
  fireEvent.click(screen.getByText("Keep"));
  await waitFor(() => expect(screen.queryByTestId("memory-remembered-notices")).toBeNull());
  expect((await memory.get(h.owner(), guess.item.id)).state).toBe("active");
});

it("renders nothing without a chat or when nothing was learned", async () => {
  const { container } = render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_quiet" refreshKey={0} />);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(container.innerHTML).toBe("");
});

// Fault (Codex P2): dismissing a suggestion in the chat only hid it there, so it stayed pending in Memory.
it("dismisses a suggestion for real, like Memory's Dismiss, and only hides a remembered fact", async () => {
  const guess = await memory.remember(h.owner(), { content: "Might live in Oslo", kind: "fact", source: fromChat("chat_dismiss"), state: "suggested" });
  const fact = await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source: fromChat("chat_dismiss"), state: "active" });
  render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_dismiss" refreshKey={1} />);
  await screen.findByText("Matrix suggests remembering: “Might live in Oslo”");
  for (const button of screen.getAllByLabelText("Dismiss")) fireEvent.click(button);
  await waitFor(() => expect(screen.queryByTestId("memory-remembered-notices")).toBeNull());
  expect((await memory.list(h.owner(), { state: "suggested" })).items.map((item) => item.id)).not.toContain(guess.item.id);
  expect((await memory.get(h.owner(), fact.item.id)).state).toBe("active");
});

// Fault (Electron): the notices remount under each new last message and dismissed cards come back.
it("keeps a host-held dismissal across a remount", async () => {
  await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source: fromChat("chat_held"), state: "active" });
  const held: string[] = [];
  const first = render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_held" refreshKey={1} dismissed={held} onDismiss={(id) => held.push(id)} />);
  fireEvent.click(await screen.findByLabelText("Dismiss"));
  expect(held).toHaveLength(1);
  first.unmount();
  const { container } = render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_held" refreshKey={2} dismissed={[...held]} />);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(container.textContent).not.toContain("Prefers short answers");
});
