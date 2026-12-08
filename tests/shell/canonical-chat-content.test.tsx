import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";
// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState.js";
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));

it.each([false, true])("renders streaming through an in-flight rename (%s) without skipping deltas", async (rename) => {
  vi.useFakeTimers();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; } }), {
    headers: { "content-type": "text/event-stream" },
  });
  const chat = { id: "chat_content", ownerScope: { type: "personal", ownerId: "owner_test" },
    title: "Content", titleVersion: 0, lifecycle: "active", attention: "none", revision: 1, messageCount: 0,
    createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z" };
  const record = { chat, activeRun: { runId: "run_content", turnId: "cturn_content", status: "running" } };
  const detail = vi.fn(async () => Response.json({ record, messages: [], runs: [], turns: [], activities: [] }));
  stubLegacyChatFetch( vi.fn(async (url: string) => {
    if (url.endsWith("/api/chats/events?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&eventVersion=1&fundingVersion=1&importSourceVersion=1")) return stream;
    if (url.includes("/title?")) return Response.json({ ...record, chat: { ...chat, title: "Manual", titleVersion: 1, revision: 4 } });
    if (url.includes("/api/chats?")) return Response.json({ items: [record] });
    return detail();
  }));
  const hook = renderHook(() => useCanonicalChatState());
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    if (rename) await act(async () => { await hook.result.current.renameConversation!(chat.id, "Manual"); });
    const message = { id: "msg_content", chatId: chat.id, role: "assistant", state: "pending", seq: 1,
      runId: "run_content", turnId: "cturn_content", createdAt: chat.createdAt, parts: [{ type: "text", text: "hello" }] };
    const frames = [
      { type: "chat.stream.attached" }, { type: "chat.replay.end" },
      { type: "chat.content", event: { cursor: 2, revision: 2, chatId: chat.id, eventType: "run.message", createdAt: chat.createdAt },
        content: { record: { ...record, chat: { ...chat, revision: 2 } }, messageDelta: { message, partIndex: 0, offset: 0 } } },
      { type: "chat.content", event: { cursor: 3, revision: 3, chatId: chat.id, eventType: "run.completed", createdAt: chat.createdAt },
        content: { record: { chat: { ...chat, revision: 3 } }, messages: [{ ...message, state: "committed" }] } },
    ];
    controller.enqueue(new TextEncoder().encode(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(hook.result.current.messages[0]?.content).toBe("hello");
    expect(hook.result.current.busy).toBe(false);
    expect(hook.result.current.activeConversationTitle).toBe(rename ? "Manual" : "Content");
    expect(detail).toHaveBeenCalledTimes(1);
  } finally { hook.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});

// Fault: a rewind's metadata-only update keeps the rewound messages on screen until reload.
// Fault (Greptile #4153): the gateway's real projection sends empty arrays, not a missing key, so the reread was skipped.
it.each([
  ["without a messages key", {}],
  ["with the projection's empty arrays", { messages: [], turns: [], runs: [], activities: [] }],
])("refetches the open chat when an update carries no messages (%s), so rewound messages disappear", async (_shape, extra) => {
  vi.useFakeTimers();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; } }), { headers: { "content-type": "text/event-stream" } });
  const chat = { id: "chat_rewound", ownerScope: { type: "personal", ownerId: "owner_test" },
    title: "Rewound", titleVersion: 0, lifecycle: "active", attention: "none", revision: 1, messageCount: 2,
    createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z" };
  const message = (seq: number, role: string, text: string) => ({ id: `msg_rw_${seq}`, chatId: chat.id, role, state: "committed", seq,
    createdAt: chat.createdAt, parts: [{ type: "text", text }] });
  let rewound = false;
  const detail = vi.fn(async () => Response.json({ record: { chat: { ...chat, revision: rewound ? 2 : 1 } },
    messages: rewound ? [message(1, "user", "question")] : [message(1, "user", "question"), message(2, "assistant", "answer")], runs: [], turns: [], activities: [] }));
  stubLegacyChatFetch(vi.fn(async (url: string) => {
    if (url.includes("/api/chats/events?")) return stream;
    if (url.includes("/api/chats?")) return Response.json({ items: [{ chat }] });
    return detail();
  }));
  const hook = renderHook(() => useCanonicalChatState());
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(hook.result.current.messages.map((m) => m.content)).toEqual(["question", "answer"]);
    rewound = true;
    const frames = [{ type: "chat.stream.attached" }, { type: "chat.replay.end" },
      { type: "chat.content", event: { cursor: 2, revision: 2, chatId: chat.id, eventType: "chat.updated", createdAt: chat.createdAt },
        content: { record: { chat: { ...chat, revision: 2 } }, ...extra } }];
    controller.enqueue(new TextEncoder().encode(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(hook.result.current.messages.map((m) => m.content)).toEqual(["question"]);
  } finally { hook.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
