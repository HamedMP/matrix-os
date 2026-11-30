import { describe, expect, it } from "vitest";
import * as gateway from "../../../packages/gateway/src/factory/threads/chat-mode.js";
import {
  FACTORY_CHAT_NOT_DELIVERED, FACTORY_CHAT_RATE_LIMITED, FACTORY_CHAT_SENT_NOTICE, FACTORY_CHAT_TEXT_ONLY, factoryChatFailureCopy, factoryChatSendOutcome,
} from "../../../packages/ui/src/control-tower/factory-chat.js";

const { FACTORY_MODE_NOTICE } = gateway;

// Fault detected: a card chat in factory mode reports a successful hand-off to the
// factory as "Chat is busy", or renders an arbitrary server string.
describe("card chat factory mode send outcome", () => {
  it("recognizes the gateway's factory-mode refusal as a message sent to the factory", () => {
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: FACTORY_MODE_NOTICE })).toBe("sent");
    expect(FACTORY_CHAT_SENT_NOTICE).toBe("Sent to the factory");
  });

  it("recognizes the factory's per-sender rate limit", () => {
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: FACTORY_CHAT_RATE_LIMITED })).toBe("rate_limited");
  });

  // Fault detected: a turn the factory refused (attachment-only, over 8 KiB, not delivered) is shown as sent.
  it("classifies the gateway's non-delivery answers as failures with their own copy", () => {
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: gateway.FACTORY_CHAT_TEXT_ONLY })).toBe("text_only");
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: gateway.FACTORY_CHAT_NOT_DELIVERED })).toBe("not_delivered");
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: gateway.FACTORY_CHAT_RATE_LIMITED })).toBe("rate_limited");
    expect(factoryChatFailureCopy("text_only")).toBe(FACTORY_CHAT_TEXT_ONLY);
    expect(factoryChatFailureCopy("not_delivered")).toBe(FACTORY_CHAT_NOT_DELIVERED);
    expect(factoryChatFailureCopy("rate_limited")).toBe(FACTORY_CHAT_RATE_LIMITED);
    expect(factoryChatFailureCopy("sent")).toBeNull();
    expect(factoryChatFailureCopy(undefined)).toBeNull();
  });

  it("leaves ordinary busy chats and other codes alone", () => {
    expect(factoryChatSendOutcome({ code: "chat_busy", safeMessage: "This Chat already has an active Run." })).toBeNull();
    expect(factoryChatSendOutcome({ code: "chat_conflict", safeMessage: FACTORY_MODE_NOTICE })).toBeNull();
    expect(factoryChatSendOutcome({ code: "chat_busy" })).toBeNull();
    expect(factoryChatSendOutcome(null)).toBeNull();
    expect(factoryChatSendOutcome("chat_busy")).toBeNull();
  });
});
