// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { CanonicalChatInvalidation as CanonicalChatEvent } from "../../../packages/ui/src/canonical-chat-event-source.js";
import { useChatMemoryRememberedTick } from "../../../packages/ui/src/chat/use-chat-memory-remembered.js";
import { subscribeToChatMemoryRemembered } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { listenForWebMemoryRemembered, publishWebMemoryRemembered } from "../../../shell/src/components/chat/web-memory-remembered.js";

/** A stand-in for the owner chat stream: the real subscription helper filters and validates its events. */
function stream() {
  const listeners = new Set<(event: CanonicalChatEvent) => void>();
  return {
    source: { subscribe: (listener: (event: CanonicalChatEvent) => void) => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; } },
    emit: (chatId: string, memoryId: string) => {
      const event = { type: "chat.changed", eventType: "chat.memory.remembered", chatId, memoryId, cursor: 1, revision: 1, createdAt: new Date().toISOString() } as unknown as CanonicalChatEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

// Fault (Codex P1-7): a memory saved while the reply was still running never showed its Remembered card, because the
// notices reloaded only when the message count changed.
it("ticks once per newly remembered memory of the open chat on Electron's stream", () => {
  const { source, emit } = stream();
  const subscribe = (chatId: string, listener: (memoryId: string) => void) =>
    subscribeToChatMemoryRemembered(source as never, chatId, (event) => listener(event.memoryId));
  const { result } = renderHook(() => useChatMemoryRememberedTick(subscribe, "chat_ticks"));
  expect(result.current).toBe(0);
  act(() => { emit("chat_ticks", "umem_aaaaaaaaaa"); });
  expect(result.current).toBe(1);
  act(() => { emit("chat_ticks", "umem_aaaaaaaaaa"); emit("chat_other", "umem_bbbbbbbbbb"); });
  expect(result.current).toBe(1);
  act(() => { emit("chat_ticks", "umem_cccccccccc"); });
  expect(result.current).toBe(2);
});

it("ticks on Web from memories the chat state publishes for the open chat", () => {
  const { result, rerender } = renderHook(({ chatId }) => useChatMemoryRememberedTick(listenForWebMemoryRemembered, chatId), { initialProps: { chatId: "chat_web" } });
  act(() => { publishWebMemoryRemembered("chat_web", "umem_dddddddddd"); publishWebMemoryRemembered("chat_elsewhere", "umem_eeeeeeeeee"); });
  expect(result.current).toBe(1);
  rerender({ chatId: "chat_elsewhere" });
  expect(result.current).toBe(0);
  act(() => { publishWebMemoryRemembered("chat_web", "umem_ffffffffff"); });
  expect(result.current).toBe(0);
  act(() => { publishWebMemoryRemembered("chat_elsewhere", "umem_gggggggggg"); });
  expect(result.current).toBe(1);
});
