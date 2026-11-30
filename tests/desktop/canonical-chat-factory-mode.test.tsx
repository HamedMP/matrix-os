// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FACTORY_CHAT_NOT_DELIVERED, FACTORY_CHAT_TEXT_ONLY, FACTORY_MODE_NOTICE } from "../../packages/gateway/src/factory/threads/chat-mode.js";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import type { CanonicalChatClient } from "@desktop/renderer/src/lib/canonical-chat-client";
import { canonicalChatSubmitFailureReason } from "@desktop/renderer/src/features/chat/canonical-chat-submit-error";
import { useCanonicalChatRouteController } from "@desktop/renderer/src/features/chat/use-canonical-chat-route-controller";
import { AppError } from "@desktop/shared/app-error";

const CREATED = "2026-11-01T00:00:00.000Z";
const record = (revision: number) => ({
  chat: {
    id: "chat_card", ownerScope: { type: "personal" as const, ownerId: "owner_1" }, title: "Card", lifecycle: "active" as const,
    attention: "none" as const, revision, messageCount: revision, createdAt: CREATED, updatedAt: CREATED,
  },
});
const message = (id: string, seq: number, role: "user" | "assistant", text: string) => ({
  id, chatId: "chat_card", seq, role, state: "committed" as const, parts: [{ type: "text" as const, text }], createdAt: CREATED,
});
const TURN = {
  parts: [{ type: "text" as const, text: "use the settings toggle" }],
  selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default" as const, permissionMode: "supervised" as const,
};

function cardClient(error: AppError) {
  let routed = false;
  return {
    list: vi.fn(async () => ({ items: [record(routed ? 3 : 1)] })),
    search: vi.fn(async () => ({ items: [] })),
    getDetail: vi.fn(async () => ({
      record: record(routed ? 3 : 1), turns: [], runs: [], activities: [],
      messages: routed
        ? [message("msg_1", 1, "assistant", "Card created"), message("msg_2", 2, "user", "use the settings toggle"), message("msg_3", 3, "assistant", "Ada: on it")]
        : [message("msg_1", 1, "assistant", "Card created")],
    })),
    admitTurn: vi.fn(async () => { routed = error.factory === "sent"; throw error; }),
    acknowledgeCompletion: vi.fn(), create: vi.fn(), updateProject: vi.fn(), queueTurn: vi.fn(), steerRun: vi.fn(),
    cancelQueuedTurn: vi.fn(), reorderQueuedTurns: vi.fn(), cancelRun: vi.fn(), submitApproval: vi.fn(), retryTurn: vi.fn(),
  } as unknown as CanonicalChatClient;
}

// Fault detected: Electron Desktop reports a message handed to the factory as a failed
// send, keeps the draft, and never shows the factory thread.
describe("Electron Desktop card chat in factory mode", () => {
  it("reads the factory-mode answer from the gateway's 409 body", async () => {
    const respond = (safeMessage: string) => createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary",
      fetchFn: vi.fn(async () => Response.json({ error: { code: "chat_busy", safeMessage, retryable: false } }, { status: 409 })) });
    await expect(respond(FACTORY_MODE_NOTICE).post("/api/chats/chat_card/turns", {})).rejects.toMatchObject({ detail: "chat_busy", factory: "sent" });
    await expect(respond("Too many messages. Try again in a minute.").post("/api/chats/chat_card/turns", {})).rejects.toMatchObject({ factory: "rate_limited" });
    await expect(respond(FACTORY_CHAT_TEXT_ONLY).post("/api/chats/chat_card/turns", {})).rejects.toMatchObject({ factory: "text_only" });
    await expect(respond(FACTORY_CHAT_NOT_DELIVERED).post("/api/chats/chat_card/turns", {})).rejects.toMatchObject({ factory: "not_delivered" });
    const plain = await respond("This Chat already has an active Run.").post("/api/chats/chat_card/turns", {}).catch((error: unknown) => error);
    expect((plain as AppError).factory).toBeUndefined();
  });

  it("clears the draft, shows the mirrored thread and says the message went to the factory", async () => {
    const source = cardClient(new AppError("server", { detail: "chat_busy", httpStatus: 409, factory: "sent" }));
    const { result } = renderHook(() => useCanonicalChatRouteController({
      client: source, projectId: null, active: true, initialChatId: "chat_card", autoSelectFirst: false, externalNavigation: true,
    }));
    await waitFor(() => expect(result.current.detail?.record.chat.id).toBe("chat_card"));
    const onAccepted = vi.fn();
    await act(async () => { await result.current.submitTurn(TURN, "Card", null, onAccepted); });
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("Sent to the factory");
    await waitFor(() => expect(result.current.detail?.messages.map((entry) => entry.id)).toEqual(["msg_1", "msg_2", "msg_3"]));
  });

  // Fault detected: a retry the factory received after a timed-out first send still says
  // "unconfirmed" and keeps the draft, so the owner sends the message to the factory again.
  it("reports a retried send the factory received as sent after the first send timed out", async () => {
    const source = cardClient(new AppError("server", { detail: "chat_busy", httpStatus: 409, factory: "sent" }));
    const factorySend = vi.mocked(source.admitTurn).getMockImplementation()!;
    vi.mocked(source.admitTurn).mockImplementationOnce(async () => { throw new AppError("network", { detail: "timeout" }); });
    const { result } = renderHook(() => useCanonicalChatRouteController({
      client: source, projectId: null, active: true, initialChatId: "chat_card", autoSelectFirst: false, externalNavigation: true,
    }));
    await waitFor(() => expect(result.current.detail?.record.chat.id).toBe("chat_card"));
    const first = vi.fn();
    await act(async () => { await result.current.submitTurn(TURN, "Card", null, first); });
    expect(first).not.toHaveBeenCalled();
    expect(result.current.error).toBe("Message status is unconfirmed. You can retry safely.");
    vi.mocked(source.admitTurn).mockImplementation(factorySend);
    const retry = vi.fn();
    await act(async () => { await result.current.submitTurn(TURN, "Card", null, retry); });
    expect(source.admitTurn).toHaveBeenCalledTimes(2);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("Sent to the factory");
  });

  it("keeps the draft and the rate-limit copy when the factory throttles the sender", async () => {
    const source = cardClient(new AppError("server", { detail: "chat_busy", httpStatus: 409, factory: "rate_limited" }));
    const { result } = renderHook(() => useCanonicalChatRouteController({
      client: source, projectId: null, active: true, initialChatId: "chat_card", autoSelectFirst: false, externalNavigation: true,
    }));
    await waitFor(() => expect(result.current.detail?.record.chat.id).toBe("chat_card"));
    const onAccepted = vi.fn();
    await act(async () => { await result.current.submitTurn(TURN, "Card", null, onAccepted); });
    expect(onAccepted).not.toHaveBeenCalled();
    expect(result.current.error).toContain("Too many messages. Try again in a minute.");
    expect(canonicalChatSubmitFailureReason(new AppError("server", { detail: "chat_busy", factory: "rate_limited" })))
      .toBe("Too many messages. Try again in a minute.");
  });
});

// Fault detected: Electron Desktop clears the draft and says "Sent to the factory" for a
// long or attachment-only message the factory never received.
describe("Electron Desktop card chat factory refusals", () => {
  it.each([
    ["text_only", FACTORY_CHAT_TEXT_ONLY],
    ["not_delivered", FACTORY_CHAT_NOT_DELIVERED],
  ] as const)("keeps the draft and shows the reason when the factory answers %s", async (factory, copy) => {
    const source = cardClient(new AppError("server", { detail: "chat_busy", httpStatus: 409, factory }));
    const { result } = renderHook(() => useCanonicalChatRouteController({
      client: source, projectId: null, active: true, initialChatId: "chat_card", autoSelectFirst: false, externalNavigation: true,
    }));
    await waitFor(() => expect(result.current.detail?.record.chat.id).toBe("chat_card"));
    const onAccepted = vi.fn();
    await act(async () => { await result.current.submitTurn(TURN, "Card", null, onAccepted); });
    expect(onAccepted).not.toHaveBeenCalled();
    expect(result.current.error).toContain(copy);
    expect(result.current.error).not.toBe("Sent to the factory");
  });
});

describe("Electron Desktop card chat thread rendering", () => {
  it("renders factory messages the gateway mirrors into the chat without a Turn", async () => {
    const { canonicalChatPresentation } = await import("@desktop/renderer/src/features/chat/canonical-chat-presentation");
    const views = canonicalChatPresentation({
      record: record(3), turns: [], runs: [], activities: [],
      messages: [message("msg_factory_a", 1, "user", "Hamed via Slack: use the toggle"), message("msg_factory_b", 2, "assistant", "Ada: on it")],
    });
    expect(views.map((view) => view.id)).toEqual(["msg_factory_a", "msg_factory_b"]);
    expect(views[0]!.user?.markdown).toBe("Hamed via Slack: use the toggle");
    expect(views[1]!.final).toMatchObject({ markdown: "Ada: on it" });
  });
});
