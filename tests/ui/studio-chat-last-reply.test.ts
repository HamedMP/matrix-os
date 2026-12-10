// Detects (WS-5, ENG-761, attention 'until the agent replies' for chats, mirroring studio-presence-last-reply for
// terminals): a snoozed chat waking on any newer activity (the owner reading it, sending a message) instead of the
// agent's reply; a chat whose gateway says "no reply yet" falling back to its activity time; an until-reply snooze that
// never wakes after the agent's next outcome; and a detail or stream merge dropping the list's reply time.
import { describe, expect, it } from "vitest";
import type { AttentionState } from "../../packages/contracts/src/studio/attention.js";
import { attentionEntries, attentionEntryReplyAt, withAttention } from "../../packages/ui/src/studio/model/attention-items.js";
import { attentionStatusOf, lifecycleAttention } from "../../packages/ui/src/studio/model/sidebar-shelves.js";
import type { SidebarChatSource, SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model.js";
import { mergeChatNavigationRecord, type ChatNavigationRecord } from "../../packages/ui/src/chat-navigation/projection.js";

const NOW = 1_796_900_000_000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const COMPUTER = "local";
const snoozedAt = iso(-30_000);

function place(chat: SidebarChatSource) {
  const sources: SidebarSources = { computers: [], chats: [chat], now: NOW };
  const entries = attentionEntries(sources, { defaultComputerId: COMPUTER });
  const entry = entries[0]!;
  const state: AttentionState = {
    item: entry.ref, snoozedAt, snoozedUntil: null, snooze: "until-reply",
    settledAt: null, settleReason: null, archivedAt: null, scopes: [], revision: 1, updatedAt: snoozedAt,
  };
  const enriched = withAttention(sources, entries, new Map([[entry.key, state]])).chats![0]!;
  return {
    snoozed: lifecycleAttention(enriched.lifecycle, { status: attentionStatusOf(enriched.status), updatedAt: enriched.updatedAt ?? null }, { nowMs: NOW }).snoozed,
    replyAt: attentionEntryReplyAt(entry),
  };
}
const chat = (status: SidebarChatSource["status"], updatedAt: string, lastReplyAt?: string | null): SidebarChatSource => ({
  id: "chat_reply_1", title: "Research", status, updatedAt, ...(lastReplyAt === undefined ? {} : { lastReplyAt }),
});

describe("chat lastReplyAt drives until-reply snoozes", () => {
  it("stays snoozed through newer owner activity when the agent's last reply is older than the snooze", () => {
    // Done (an unseen reply) with activity after the snooze: the owner sent a message, or the chat was touched.
    expect(place(chat("done", iso(-5_000), iso(-60_000))).snoozed).toBe(true);
    expect(place(chat("working", iso(-1_000), iso(-60_000))).snoozed).toBe(true);
  });

  it("stays snoozed while the gateway says the agent has not replied yet (no activity-time fallback)", () => {
    const placed = place(chat("done", iso(-5_000), null));
    expect(placed.replyAt).toBeNull();
    expect(placed.snoozed).toBe(true);
  });

  it("wakes on the agent's next reply: a turn end, a question, a failure", () => {
    expect(place(chat("done", iso(-1_000), iso(-1_000))).snoozed).toBe(false);
    expect(place(chat("needs-you", iso(-2_000), iso(-2_000))).snoozed).toBe(false);
    expect(place(chat("failed", iso(-3_000), iso(-3_000))).snoozed).toBe(false);
    expect(place(chat("idle", iso(-3_000), iso(-3_000))).replyAt).toBe(iso(-3_000));
  });

  it("keeps the old reading for a chat from a gateway that does not send lastReplyAt", () => {
    expect(place(chat("done", iso(-1_000))).snoozed).toBe(false);
    expect(place(chat("working", iso(-1_000))).snoozed).toBe(true);
  });
});

describe("navigation merges keep the list's reply time", () => {
  const base = {
    chat: {
      id: "chat_reply_1", title: "Research", titleVersion: 0, activityAt: iso(-60_000), lifecycle: "active", attention: "none",
      revision: 3, messageCount: 2, userState: { readThroughSeq: 0, pinned: false, muted: false }, createdAt: iso(-120_000), updatedAt: iso(-60_000),
    },
    readState: { unread: true, markedUnread: false, version: 1, readThroughSeq: 1, latestIncomingSeq: 2 },
  } as ChatNavigationRecord;

  it("a detail record (which has no reply time) leaves it; a newer list record replaces it", () => {
    const listed = { ...base, lastReplyAt: iso(-60_000) };
    const detail = { ...base, chat: { ...base.chat, revision: 4 } };
    expect(mergeChatNavigationRecord(listed, detail).lastReplyAt).toBe(iso(-60_000));
    const newer = { ...base, chat: { ...base.chat, revision: 5 }, lastReplyAt: iso(-1_000) };
    expect(mergeChatNavigationRecord(listed, newer).lastReplyAt).toBe(iso(-1_000));
    const older = { ...base, chat: { ...base.chat, revision: 2 }, lastReplyAt: iso(-90_000) };
    expect(mergeChatNavigationRecord(listed, older).lastReplyAt).toBe(iso(-60_000));
  });
});
