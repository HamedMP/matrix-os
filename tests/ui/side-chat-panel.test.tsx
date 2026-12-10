// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SideChatPanel } from "../../packages/ui/src/chat/SideChatPanel";

afterEach(cleanup);

it("keeps side answers in the side transcript and copies an editable draft to main", async () => {
  const empty = { threadId: null, messages: [] };
  const created = { threadId: "side_" + "a".repeat(32), messages: [] };
  const answered = { threadId: created.threadId, messages: [
    { seq: 1, role: "user" as const, content: "Question", createdAt: "2026-11-12T00:00:00.000Z" },
    { seq: 2, role: "assistant" as const, content: "Draft answer", createdAt: "2026-11-12T00:00:01.000Z" },
  ] };
  const client = { getSideChat: vi.fn(async () => empty), createSideChat: vi.fn(async () => created), askSideChat: vi.fn(async () => answered) };
  const sendToMain = vi.fn();
  render(<SideChatPanel chatId="chat_main" client={client} onSendToMain={sendToMain}/>);
  await waitFor(() => expect(screen.queryByText("Loading side chat…")).toBeNull());
  fireEvent.change(screen.getByRole("textbox", { name: "Ask side chat" }), { target: { value: "Question" } });
  const send = screen.getByRole("button", { name: "Send side question" });
  fireEvent.click(send);
  await waitFor(() => expect(client.askSideChat).toHaveBeenCalledWith("chat_main", expect.objectContaining({ text: "Question" })));
  fireEvent.click(await screen.findByRole("button", { name: "Send to main chat" }));
  expect(sendToMain).toHaveBeenCalledWith("Draft answer");
  // Figma 5.12: the fork turn is said once, in the header; no dark note box or helper paragraph.
  expect(screen.queryByRole("note")).toBeNull();
  expect(screen.queryByText(/Ask about this chat/)).toBeNull();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  fireEvent.click(screen.getByRole("button", { name: "Copy answer" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("Draft answer"));
  expect(screen.getByPlaceholderText("Ask on the side…")).toBeTruthy();
});

// Figma 5.12 `3067:21821` side chat (rendered by Web's inspector and Electron's work inspector and both /btw sheets):
// the header names the turn a forked thread reads up to, and a line says it only reads the main run.
const sideClient = (forkedFrom?: { seq: number; turn: number }) => ({
  getSideChat: vi.fn(async () => ({ threadId: null, messages: [], ...(forkedFrom ? { forkedFrom } : {}) })),
  createSideChat: vi.fn(), askSideChat: vi.fn(),
});

// Fault: the side chat did not say which turn it was forked from, or that it never interrupts the main run.
it("heads a turn-anchored side chat with forked from turn N and the read-only line", async () => {
  render(<SideChatPanel chatId="chat_main" client={sideClient({ seq: 5, turn: 3 })} onSendToMain={vi.fn()}/>);
  const header = await screen.findByTestId("side-chat-head");
  await waitFor(() => expect(header.textContent).toContain("forked from turn 3"));
  expect(screen.getByText("Reads the main run; never interrupts it.")).toBeTruthy();
});

// Fault: the whole-chat /btw thread claimed a fork turn it does not have.
it("leaves the fork meta off the whole-chat /btw thread but keeps the read-only line", async () => {
  render(<SideChatPanel chatId="chat_main" client={sideClient()} onSendToMain={vi.fn()}/>);
  await waitFor(() => expect(screen.queryByText("Loading side chat…")).toBeNull());
  expect(screen.getByTestId("side-chat-head").textContent).not.toContain("forked from turn");
  expect(screen.getByText("Reads the main run; never interrupts it.")).toBeTruthy();
});
