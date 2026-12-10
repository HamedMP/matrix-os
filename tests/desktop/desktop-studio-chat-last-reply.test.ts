// Outcome: on Electron, a chat snoozed "until the agent replies" wakes on the agent's reply, as on Web (WS-5 lastReplyAt).
// Fault detected: Electron chat rows dropped the gateway's lastReplyAt, so the snooze fell back to activity time.
import { describe, expect, it } from "vitest";
import { sidebarChat } from "../../desktop/src/renderer/src/features/studio/desktop-studio-chats";

const record = (lastReplyAt?: string | null) => ({
  chat: { id: "chat_1", title: "Plan", attention: "none", updatedAt: "2026-12-10T20:00:00.000Z" },
  ...(lastReplyAt !== undefined ? { lastReplyAt } : {}),
}) as never;

describe("Electron sidebar chat rows", () => {
  it("carry the gateway's lastReplyAt, including null for no reply yet", () => {
    const now = Date.parse("2026-12-10T21:00:00.000Z");
    expect(sidebarChat(record("2026-12-10T20:30:00.000Z"), "computer:primary", now).lastReplyAt).toBe("2026-12-10T20:30:00.000Z");
    expect(sidebarChat(record(null), "computer:primary", now).lastReplyAt).toBeNull();
    expect("lastReplyAt" in sidebarChat(record(), "computer:primary", now)).toBe(false);
  });
});
