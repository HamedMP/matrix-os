import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";
// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_CHAT_NOT_DELIVERED, FACTORY_CHAT_TEXT_ONLY, FACTORY_MODE_NOTICE } from "../../packages/gateway/src/factory/threads/chat-mode.js";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState.js";

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));

const CREATED = "2026-11-01T00:00:00.000Z";

function record(revision: number) {
  return {
    chat: {
      id: "chat_card", ownerScope: { type: "personal" as const, ownerId: "owner_shell" }, title: "Card", titleVersion: 0,
      lifecycle: "active" as const, attention: "none" as const, revision, messageCount: revision,
      currentSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" }, createdAt: CREATED, updatedAt: CREATED,
    },
  };
}

function message(id: string, seq: number, role: "user" | "assistant", text: string) {
  return { id, chatId: "chat_card", seq, role, state: "committed", parts: [{ type: "text", text }], createdAt: CREATED };
}

const SUBMIT = { instanceId: "pi_default", model: "anthropic:claude-sonnet-5", interactionMode: "supervised", permissionMode: "default" } as const;

function cardChat(turnError: { code: string; safeMessage: string; retryable: boolean }) {
  let routed = false;
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [record(routed ? 3 : 1)] });
    if (url.includes("/api/chats/chat_card?") && init?.method === undefined) {
      const messages = [message("msg_start", 1, "assistant", "Card created")];
      // The gateway mirrors the routed message and the factory's reply into the card chat.
      if (routed) messages.push(message("msg_factory_user", 2, "user", "use the settings toggle"), message("msg_factory_reply", 3, "assistant", "Ada: on it"));
      return Response.json({ record: record(routed ? 3 : 1), messages, turns: [], runs: [], activities: [] });
    }
    if (url.includes("/api/chats/chat_card/turns")) {
      routed = turnError.safeMessage === FACTORY_MODE_NOTICE;
      return Response.json({ error: turnError }, { status: 409 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  stubLegacyChatFetch(fetchFn);
  return fetchFn;
}

async function openCard() {
  const view = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(view.result.current.messages[0]?.content).toBe("Card created"));
  return view;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("card chat in factory mode (Web Desktop and Web Canvas Chat)", () => {
  it("treats a message handed to the factory as sent and shows the factory thread", async () => {
    cardChat({ code: "chat_busy", safeMessage: FACTORY_MODE_NOTICE, retryable: false });
    const { result } = await openCard();
    let accepted: boolean | undefined;
    await act(async () => { accepted = await result.current.submitMessage("use the settings toggle", undefined, SUBMIT); });
    expect(accepted).toBe(true);
    await waitFor(() => expect(result.current.messages.map((entry) => entry.content)).toEqual([
      "Card created", "use the settings toggle", "Ada: on it", "Sent to the factory",
    ]));
    expect(result.current.messages.some((entry) => /busy|active response|could not/i.test(entry.content))).toBe(false);
  });

  // Fault detected: a retry the factory received after a timed-out first send still says
  // "unconfirmed" and keeps the draft, so the owner sends the message to the factory again.
  it("reports a retried send the factory received as sent after the first send timed out", async () => {
    const fetchFn = cardChat({ code: "chat_busy", safeMessage: FACTORY_MODE_NOTICE, retryable: false });
    const factoryFetch = fetchFn.getMockImplementation()!;
    let timedOut = false;
    fetchFn.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!timedOut && url.includes("/api/chats/chat_card/turns")) { timedOut = true; throw new DOMException("timed out", "TimeoutError"); }
      return factoryFetch(url, init);
    });
    const { result } = await openCard();
    let accepted: boolean | undefined;
    await act(async () => { accepted = await result.current.submitMessage("use the settings toggle", undefined, SUBMIT); });
    expect(accepted).toBe(false);
    expect(result.current.messages.at(-1)?.content).toBe("Message status is unconfirmed. You can retry safely.");
    await act(async () => { accepted = await result.current.submitMessage("use the settings toggle", undefined, SUBMIT); });
    expect(accepted).toBe(true);
    await waitFor(() => expect(result.current.messages.at(-1)?.content).toBe("Sent to the factory"));
  });

  it("keeps the draft and says to wait when the factory rate-limits the sender", async () => {
    cardChat({ code: "chat_busy", safeMessage: "Too many messages. Try again in a minute.", retryable: true });
    const { result } = await openCard();
    let accepted: boolean | undefined;
    await act(async () => { accepted = await result.current.submitMessage("again", undefined, SUBMIT); });
    expect(accepted).toBe(false);
    expect(result.current.messages.at(-1)?.content).toBe("Too many messages. Try again in a minute.");
  });

  // Fault detected: Web Chat clears the draft and says "Sent to the factory" for a long or
  // attachment-only message the factory never received.
  it.each([
    ["a 9 KiB message", "x".repeat(9 * 1024), FACTORY_CHAT_TEXT_ONLY],
    ["a message the factory could not take", "hello", FACTORY_CHAT_NOT_DELIVERED],
  ])("keeps the draft and does not report success for %s", async (_label, text, safeMessage) => {
    cardChat({ code: "chat_busy", safeMessage, retryable: false });
    const { result } = await openCard();
    let accepted: boolean | undefined;
    await act(async () => { accepted = await result.current.submitMessage(text, undefined, SUBMIT); });
    expect(accepted).toBe(false);
    expect(result.current.messages.at(-1)?.content).toBe(safeMessage);
    expect(result.current.messages.some((entry) => entry.content === "Sent to the factory")).toBe(false);
  });

  it("still reports an ordinary busy chat as an error", async () => {
    cardChat({ code: "chat_busy", safeMessage: "This Chat already has an active Run.", retryable: false });
    const { result } = await openCard();
    let accepted: boolean | undefined;
    await act(async () => { accepted = await result.current.submitMessage("hello", undefined, SUBMIT); });
    expect(accepted).toBe(false);
    expect(result.current.messages.at(-1)?.content).toBe("This Chat already has an active response. Wait for it to finish or stop it.");
  });
});

describe("card chat factory send while another chat loads", () => {
  // Fault detected: a factory send in chat A reloads A after the user switched to chat B,
  // invalidating B's in-flight detail request so B never shows its messages.
  it("keeps the newly selected chat's transcript when the factory send settles", async () => {
    let releaseTurn: () => void = () => {};
    let releaseOther: () => void = () => {};
    const other = { ...record(1), chat: { ...record(1).chat, id: "chat_other", title: "Other", updatedAt: "2026-10-01T00:00:00.000Z" } };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record(1), other] });
      if (url.includes("/api/chats/chat_card?") && init?.method === undefined) {
        return Response.json({ record: record(1), messages: [message("msg_start", 1, "assistant", "Card created")], turns: [], runs: [], activities: [] });
      }
      if (url.includes("/api/chats/chat_other?") && init?.method === undefined) {
        await new Promise<void>((resolve) => { releaseOther = resolve; });
        return Response.json({ record: other, messages: [{ ...message("msg_other", 1, "assistant", "Other chat"), chatId: "chat_other" }], turns: [], runs: [], activities: [] });
      }
      if (url.includes("/api/chats/chat_card/turns")) {
        await new Promise<void>((resolve) => { releaseTurn = resolve; });
        return Response.json({ error: { code: "chat_busy", safeMessage: FACTORY_MODE_NOTICE, retryable: false } }, { status: 409 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = await openCard();
    let send: Promise<boolean> | undefined;
    act(() => { send = result.current.submitMessage("use the settings toggle", undefined, SUBMIT); });
    await waitFor(() => expect(fetchFn.mock.calls.some(([url]) => String(url).includes("/api/chats/chat_card/turns"))).toBe(true));
    act(() => { result.current.switchConversation("chat_other"); });
    await waitFor(() => expect(fetchFn.mock.calls.some(([url]) => String(url).includes("/api/chats/chat_other?"))).toBe(true));
    await act(async () => { releaseTurn(); await send; });
    await act(async () => { releaseOther(); });
    await waitFor(() => expect(result.current.messages.map((entry) => entry.content)).toContain("Other chat"));
    expect(result.current.messages.some((entry) => entry.content === "Sent to the factory")).toBe(false);
  });
});
