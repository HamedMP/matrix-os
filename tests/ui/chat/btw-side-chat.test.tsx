// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { BtwSheet } from "../../../packages/ui/src/chat/BtwSheet.js";
import { parseBtwCommand, useBtwSideChat } from "../../../packages/ui/src/chat/use-btw-side-chat.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { SideChatRepository } from "../../../packages/gateway/src/chat/side-chat-repository.js";
import { createSideChatRoutes } from "../../../packages/gateway/src/chat/side-chat-routes.js";
import { createWs5TestApp, seedChatMessages } from "../../gateway/ws5/ws5-test-app.js";

afterEach(cleanup);

it("recognises /btw with and without a question, and nothing else", () => {
  expect(parseBtwCommand("/btw what does flaky mean here?")).toBe("what does flaky mean here?");
  expect(parseBtwCommand("  /BTW   why?  ")).toBe("why?");
  expect(parseBtwCommand("/btw")).toBe("");
  expect(parseBtwCommand("/btwx no")).toBeNull();
  expect(parseBtwCommand("by the way /btw")).toBeNull();
});

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
const generate = vi.fn(async () => ({ text: "On the side: yes" }));
beforeEach(async () => {
  generate.mockClear();
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: "chat_btw", clientRequestId: "req_btw", title: "Reconnect plan" });
  ids = await seedChatMessages(h.fixture.db, "chat_btw", 6);
});
afterEach(async () => { await h?.destroy(); });

function sideRequest() {
  const app = new Hono();
  app.route("/", createSideChatRoutes({ repository: new SideChatRepository(h.fixture.db as never), generate, getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }) }));
  return async (path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => {
    const response = await app.request(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    if (!response.ok) throw Object.assign(new Error("HTTP"), { status: response.status });
    return response.json();
  };
}

// Fault: /btw posts into the main chat, or "Ask on the side" reads past the chosen turn.
it("asks on the side without touching the main chat, and forks at a turn", async () => {
  const client = createWs5ChatClient(sideRequest());
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  await act(async () => { await result.current.ask("is the retry safe?"); });
  expect(result.current.open).toBe(true);
  expect(result.current.error).toBeNull();
  expect(generate).toHaveBeenCalledTimes(1);
  const main = await h.chats.get(h.owner(), "chat_btw");
  expect(main!.chat.messageCount).toBe(6);
  await act(async () => { await result.current.ask("", ids[1]); });
  expect(generate).toHaveBeenCalledTimes(1);
  const snapshot = await client.sideChat.get("chat_btw");
  expect(snapshot.forkedFrom).toEqual({ seq: 2, turn: 1 });
  // Forking at a turn starts a separate side conversation: the earlier answer came from the whole chat.
  expect(snapshot.messages).toEqual([]);
});

// Fault: "Ask on the side" at a turn destroys the /btw conversation the owner already had.
it("brings the /btw conversation back after asking on the side at a turn", async () => {
  const client = createWs5ChatClient(sideRequest());
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  await act(async () => { await result.current.ask("is the retry safe?"); });
  await act(async () => { await result.current.ask("", ids[1]); });
  expect((await client.sideChat.get("chat_btw")).messages).toEqual([]);
  await act(async () => { await result.current.ask("and the backoff?"); });
  const snapshot = await client.sideChat.get("chat_btw");
  expect(snapshot.forkedFrom).toBeUndefined();
  expect(snapshot.messages.map((m) => m.content)).toEqual(["is the retry safe?", "On the side: yes", "and the backoff?", "On the side: yes"]);
});

// Figma 5.12 `3067:22235`: a docked right panel headed "Side chat · forked from turn N" with a close ×, one read-only
// line, the side conversation and "Ask on the side…" at the bottom. The fork turn is said once: no floating "/btw side
// chat" card, no dark "Forked from turn N." box, no helper paragraph.
it("renders the docked side chat panel with one fork line", async () => {
  const client = createWs5ChatClient(sideRequest());
  await client.sideChat.create("chat_btw", { forkedFromMessageId: ids[3] });
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  const onClose = vi.fn();
  render(<BtwSheet open asking={false} error={null} revision={0} chatId="chat_btw" chatTitle="Reconnect plan" client={result.current.panelClient} onClose={onClose} onSendToMain={vi.fn()} />);
  const panel = screen.getByRole("complementary", { name: "Side chat" });
  expect(panel).toHaveAttribute("data-placement", "docked-right");
  const header = await screen.findByTestId("side-chat-head");
  expect(await within(header).findByText("forked from turn 2")).toBeTruthy();
  expect(within(header).getByText("Side chat")).toBeTruthy();
  expect(screen.getByText("Reads the main run; never interrupts it.")).toBeTruthy();
  expect(screen.getByPlaceholderText("Ask on the side…")).toBeTruthy();
  expect(screen.queryByText("/btw side chat")).toBeNull();
  expect(screen.queryByText("Doesn't interrupt the main plan")).toBeNull();
  expect(screen.queryByText(/Forked from turn 2\./)).toBeNull();
  expect(screen.queryByText(/Ask about this chat/)).toBeNull();
  expect(screen.getAllByText(/forked from turn/i)).toHaveLength(1);

  fireEvent.click(within(header).getByRole("button", { name: "Close side chat" }));
  expect(onClose).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Ask side chat" }), { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(2);
});

it("heads the whole-chat /btw thread just Side chat", async () => {
  const client = createWs5ChatClient(sideRequest());
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  render(<BtwSheet open asking={false} error={null} revision={0} chatId="chat_btw" client={result.current.panelClient} onClose={vi.fn()} onSendToMain={vi.fn()} />);
  const header = await screen.findByTestId("side-chat-head");
  expect(within(header).getByText("Side chat")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText(/forked from turn/i)).toBeNull();
});

// Fault: a failed side question disappears with only an error, so the owner must retype it.
// Fault (Codex P1-12): a side question answered after Web stopped waiting was retried with a new request id, so the
// question was saved, answered and charged twice.
it("retries a lost side answer with the same request id, so the question is asked once", async () => {
  const real = createWs5ChatClient(sideRequest());
  const requestIds: string[] = [];
  let lose = true;
  const client = { ...real, sideChat: { ...real.sideChat, ask: async (...args: Parameters<typeof real.sideChat.ask>) => {
    requestIds.push(args[1].clientRequestId);
    const answered = await real.sideChat.ask(...args);
    if (lose) { lose = false; throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }
    return answered;
  } } };
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  await act(async () => { await result.current.ask("only once?"); });
  await act(async () => { result.current.retry!(); await new Promise((resolve) => setTimeout(resolve, 200)); });
  expect(requestIds).toHaveLength(2);
  expect(requestIds[1]).toBe(requestIds[0]);
  expect(generate).toHaveBeenCalledTimes(1);
  expect((await real.sideChat.get("chat_btw")).messages.filter((m) => m.content === "only once?")).toHaveLength(1);
});

it("keeps a failed side question for Retry", async () => {
  const real = createWs5ChatClient(sideRequest());
  let fail = true;
  const client = { ...real, sideChat: { ...real.sideChat, ask: async (...args: Parameters<typeof real.sideChat.ask>) => {
    if (fail) { fail = false; throw Object.assign(new Error("offline"), { name: "TypeError" }); }
    return real.sideChat.ask(...args);
  } } };
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  await act(async () => { await result.current.ask("is the retry safe?"); });
  expect(result.current.error).not.toBeNull();
  expect(result.current.retry).not.toBeNull();
  await act(async () => { result.current.retry!(); await new Promise((resolve) => setTimeout(resolve, 200)); });
  expect(result.current.error).toBeNull();
  expect((await real.sideChat.get("chat_btw")).messages.map((m) => m.content)).toContain("is the retry safe?");
});
