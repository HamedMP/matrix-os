// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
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

it("renders the sheet header and the side thread", async () => {
  const client = createWs5ChatClient(sideRequest());
  await client.sideChat.create("chat_btw", { forkedFromMessageId: ids[3] });
  const { result } = renderHook(() => useBtwSideChat(client, "chat_btw"));
  render(<BtwSheet open asking={false} error={null} revision={0} chatId="chat_btw" chatTitle="Reconnect plan" client={result.current.panelClient} onClose={vi.fn()} onSendToMain={vi.fn()} />);
  expect(screen.getByText("/btw side chat")).toBeTruthy();
  expect(screen.getByText("Doesn't interrupt the main plan")).toBeTruthy();
  expect(await screen.findByText(/Forked from turn 2\./)).toBeTruthy();
  expect(screen.getByPlaceholderText("Ask on the side…")).toBeTruthy();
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
