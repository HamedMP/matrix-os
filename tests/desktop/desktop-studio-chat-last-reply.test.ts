// Outcome: on Electron, a chat snoozed "until the agent replies" wakes on the agent's reply, as on Web (WS-5 lastReplyAt),
// and a failed chat's Inbox row shows the same reviewed failure line as on Web (WS-5 lastFailure, Figma 97.9).
// Faults detected: Electron chat rows dropped the gateway's lastReplyAt, so the snooze fell back to activity time; and
// Electron rows dropping, or passing unreviewed text through from, the gateway's lastFailure.
import { describe, expect, it } from "vitest";
import { sidebarChat } from "../../desktop/src/renderer/src/features/studio/desktop-studio-chats";

const record = (lastReplyAt?: string | null, lastFailure?: unknown) => ({
  chat: { id: "chat_1", title: "Plan", attention: "none", updatedAt: "2026-12-10T20:00:00.000Z" },
  ...(lastReplyAt !== undefined ? { lastReplyAt } : {}),
  ...(lastFailure !== undefined ? { lastFailure } : {}),
}) as never;

describe("Electron sidebar chat rows", () => {
  it("carry the gateway's lastReplyAt, including null for no reply yet", () => {
    const now = Date.parse("2026-12-10T21:00:00.000Z");
    expect(sidebarChat(record("2026-12-10T20:30:00.000Z"), "computer:primary", now).lastReplyAt).toBe("2026-12-10T20:30:00.000Z");
    expect(sidebarChat(record(null), "computer:primary", now).lastReplyAt).toBeNull();
    expect("lastReplyAt" in sidebarChat(record(), "computer:primary", now)).toBe(false);
  });

  it("carry the latest run's reviewed failure reason, generic for unknown or odd values, absent when none", () => {
    const now = Date.parse("2026-12-10T21:00:00.000Z");
    expect(sidebarChat(record(undefined, { code: "provider_unavailable", summary: "Sign-in required. Reconnect in Agents & providers on this computer." }), "computer:primary", now).failureReason)
      .toBe("Sign-in required. Reconnect in Agents & providers on this computer.");
    expect(sidebarChat(record(undefined, { code: "run_failed", summary: "Claude Max: 5-hour limit hit for someone@example.com" }), "computer:primary", now).failureReason)
      .toBe("The agent could not finish. Try again.");
    expect("failureReason" in sidebarChat(record(undefined, null), "computer:primary", now)).toBe(false);
    expect("failureReason" in sidebarChat(record(), "computer:primary", now)).toBe(false);
  });
});
