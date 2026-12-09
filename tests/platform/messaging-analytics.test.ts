/**
 * Spec 2795 PostHog events: without a PostHog token nothing is sent and nothing throws; event payloads
 * carry ids and states only (the type allows no text, numbers or Slack ids).
 */
import { describe, expect, it } from "vitest";
import { createMessagingAnalytics } from "../../packages/platform/src/messaging-rabbit/analytics.js";

describe("messaging analytics", () => {
  it("is a no-op without a PostHog token", async () => {
    const analytics = createMessagingAnalytics({});
    expect(() => analytics.capture("user_1", { event: "messaging_rabbit_linked", channel: "telegram", method: "deep_link" })).not.toThrow();
    await expect(analytics.shutdown()).resolves.toBeUndefined();
  });
});
