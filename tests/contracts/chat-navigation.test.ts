import { describe, expect, it } from "vitest";
import { CanonicalChatNavigationItemSchema, CanonicalChatNavigationResponseSchema, CanonicalChatNavigationQuerySchema, CanonicalChatListResponseSchema, chatNavigationFailureReason, chatNavigationFailureSummary } from "@matrix-os/contracts";
const item = { chat: { id: "chat_navigation", title: "Navigation", titleVersion: 0, lifecycle: "active", attention: "none", revision: 0, messageCount: 0, userState: { readThroughSeq: 0, pinned: false, muted: false }, createdAt: "2026-10-08T00:00:00.000Z", updatedAt: "2026-10-08T00:00:00.000Z" }, classification: { kind: "ordinary" }, persistence: "personal", readState: { unread: false, markedUnread: false, version: 0, readThroughSeq: 0, latestIncomingSeq: 0 } };
describe("navigation wire contract", () => {
  it("requires explicit classification and rejects execution/content fields", () => {
    expect(CanonicalChatNavigationItemSchema.parse(item)).toEqual(item);
    expect(CanonicalChatNavigationItemSchema.safeParse({ ...item, classification: undefined }).success).toBe(false);
    expect(CanonicalChatNavigationItemSchema.safeParse({ ...item, chat: { ...item.chat, currentSelection: {} } }).success).toBe(false);
    expect(CanonicalChatNavigationItemSchema.safeParse({ ...item, classification: { kind: "bot" } }).success).toBe(false);
  });
  // WS-5 until-reply snoozes: the agent's last reply time is additive, so snapshots from older gateways still decode.
  it("decodes the agent's last reply time when present, null or absent, and rejects one that is not an ISO time", () => {
    expect(CanonicalChatNavigationItemSchema.parse({ ...item, lastReplyAt: "2026-10-08T00:01:00.000Z" }).lastReplyAt).toBe("2026-10-08T00:01:00.000Z");
    expect(CanonicalChatNavigationItemSchema.parse({ ...item, lastReplyAt: null }).lastReplyAt).toBeNull();
    expect(CanonicalChatNavigationItemSchema.parse(item)).not.toHaveProperty("lastReplyAt");
    expect(CanonicalChatNavigationItemSchema.safeParse({ ...item, lastReplyAt: "yesterday" }).success).toBe(false);
    expect(CanonicalChatNavigationItemSchema.safeParse({ ...item, lastReplyAt: `2026-10-08T00:01:00.000Z${"0".repeat(64)}` }).success).toBe(false);
  });
  // WS-5 Inbox failure subline: the latest run's failure is additive and bounded, and a client never shows text that
  // is not reviewed copy for its code. One odd item must not reject the whole snapshot.
  it("decodes the latest run's failure when present, null or absent, and keeps odd values from rejecting the snapshot", () => {
    const failure = { code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." };
    expect(CanonicalChatNavigationItemSchema.parse({ ...item, lastFailure: failure }).lastFailure).toEqual(failure);
    expect(CanonicalChatNavigationItemSchema.parse({ ...item, lastFailure: null }).lastFailure).toBeNull();
    expect(CanonicalChatNavigationItemSchema.parse(item)).not.toHaveProperty("lastFailure");
    expect(CanonicalChatNavigationItemSchema.parse({ ...item, lastFailure: { code: "future_code", summary: "x".repeat(400) } }).lastFailure)
      .toEqual({ code: "run_failed", summary: "The agent could not finish. Try again." });
  });
  it("shows a failure's summary only when it is reviewed copy for its code, and generic copy otherwise", () => {
    expect(chatNavigationFailureReason({ code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." }))
      .toBe("Usage limit reached. Wait for reset or switch connection.");
    expect(chatNavigationFailureReason({ code: "run_failed", summary: "Usage limit reached. Resets 2026-12-10 14:00 UTC." }))
      .toBe("Usage limit reached. Resets 2026-12-10 14:00 UTC.");
    expect(chatNavigationFailureReason({ code: "service_unavailable", summary: "Chat service is temporarily unavailable. Try again." }))
      .toBe("Chat service is temporarily unavailable. Try again.");
    expect(chatNavigationFailureReason({ code: "service_unavailable", summary: "Anthropic API 529 overloaded" }))
      .toBe("The agent could not finish. Try again.");
    expect(chatNavigationFailureReason({ code: "run_failed", summary: "Chat service is temporarily unavailable. Try again." }))
      .toBe("The agent could not finish. Try again.");
    expect(chatNavigationFailureReason(null)).toBeUndefined();
    expect(chatNavigationFailureReason(undefined)).toBeUndefined();
    // Reviewed copy longer than a subline falls back to the generic line.
    expect(chatNavigationFailureSummary("agent_full_access_required")).toBe("The agent could not finish. Try again.");
    expect(chatNavigationFailureSummary("provider_unavailable", "Sign-in required. Reconnect in Agents & providers on this computer."))
      .toBe("Sign-in required. Reconnect in Agents & providers on this computer.");
  });
  it("bounds snapshots and query input independently of legacy list", () => {
    expect(CanonicalChatNavigationQuerySchema.parse({})).toEqual({ version: 1, limit: 1000 });
    expect(CanonicalChatNavigationQuerySchema.safeParse({ limit: 1001 }).success).toBe(false);
    expect(CanonicalChatNavigationQuerySchema.safeParse({ ownerId: "other" }).success).toBe(false);
    expect(CanonicalChatNavigationResponseSchema.parse({ version: 1, items: [item], truncated: false }).items).toHaveLength(1);
    expect(CanonicalChatNavigationResponseSchema.safeParse({ version: 2, items: [], truncated: false }).success).toBe(false);
    expect(CanonicalChatNavigationResponseSchema.safeParse({ version: 1, items: Array(1001).fill(item), truncated: false }).success).toBe(false);
    expect(CanonicalChatListResponseSchema.safeParse({ version: 1, items: [item], truncated: false }).success).toBe(false);
  });
});
