// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { ChatMemorySwitch } from "../../../packages/ui/src/chat/ChatMemorySwitch.js";
import { MEMORY_SWITCH_FAILED, useChatMemoryLearning } from "../../../packages/ui/src/chat/use-chat-memory-learning.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
const chatId = "chat_memory_switch";
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_memory_switch", title: "Private notes" });
});
afterEach(async () => { cleanup(); await h?.destroy(); });

// Fault: the switch shows on but the server has it off (or the reverse) after a reload.
it("turns memory off for the chat through the real route and reads it back after a reload", async () => {
  const client = createWs5ChatClient(h.request);
  const first = renderHook(() => useChatMemoryLearning(client, chatId));
  await waitFor(() => expect(first.result.current.learning).toBe("on"));
  await act(async () => { await first.result.current.set("off"); });
  first.unmount();
  const reloaded = renderHook(() => useChatMemoryLearning(client, chatId));
  await waitFor(() => expect(reloaded.result.current.learning).toBe("off"));
  const stored = await sql<{ memory_learning: string }>`SELECT memory_learning FROM chats WHERE id = ${chatId}`.execute(h.fixture.db);
  expect(stored.rows[0]?.memory_learning).toBe("off");
});

it("returns to the server's value with an allowlisted sentence when the write fails", async () => {
  const client = { ...createWs5ChatClient(h.request), setMemoryLearning: vi.fn(async () => { throw new Error("Postgres down at /var"); }) };
  const { result } = renderHook(() => useChatMemoryLearning(client, chatId));
  await waitFor(() => expect(result.current.learning).toBe("on"));
  await act(async () => { await result.current.set("off"); });
  expect(result.current.learning).toBe("on");
  expect(result.current.error).toBe(MEMORY_SWITCH_FAILED);
});

it("reads Memory off with the explanation, and is not offered in shared chats", () => {
  const onChange = vi.fn();
  render(<ChatMemorySwitch learning="off" shared={false} onChange={onChange} />);
  const toggle = screen.getByRole("switch", { name: "Remember this chat" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.textContent).toBe("Memory off");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith("on");
  cleanup();
  const { container } = render(<ChatMemorySwitch learning="on" shared onChange={onChange} />);
  expect(container.innerHTML).toBe("");
});

// Fault: chat A's late PATCH reply overwrites chat B's switch, so B looks off while it still learns.
it("ignores a late switch reply after another chat opens", async () => {
  let release!: (value: "on" | "off") => void;
  const fake = {
    memoryLearning: async () => ({ learning: "on" as const, shared: false }),
    setMemoryLearning: () => new Promise<"on" | "off">((resolve) => { release = resolve; }),
  };
  const hook = renderHook(({ id }) => useChatMemoryLearning(fake, id), { initialProps: { id: "chat_switch_a" } });
  await waitFor(() => expect(hook.result.current.learning).toBe("on"));
  let pending!: Promise<void>;
  act(() => { pending = hook.result.current.set("off"); });
  hook.rerender({ id: "chat_switch_b" });
  await waitFor(() => expect(hook.result.current.learning).toBe("on"));
  await act(async () => { release("off"); await pending; });
  expect(hook.result.current.learning).toBe("on");
});
