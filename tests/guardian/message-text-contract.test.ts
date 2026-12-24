import { describe, expect, it } from "vitest";
import {
  GuardianMessageRequestSchema,
  GuardianVpsMessageSchema,
  isGuardianMessageText,
} from "@matrix-os/contracts/onboarding-guardian";
import { assertSafeUserMessage } from "../../packages/guardian/src/agent/safe-message.js";

// One allowlist for all three hops (central safe-message, platform
// /internal/guardian/messages, VPS gateway /api/guardian/message): printable
// ASCII, newline and ’ ‘ “ ” – — …, at most 600 characters.

const ALLOWED = "It’s “starting” – almost done — wait…\nThanks ‘friend’!";
const REFUSED = [
  ["Latin-1 letter", "Café is open"],
  ["Cyrillic homoglyph", "аpp is ready"],
  ["zero-width space", "Hel​lo"],
  ["emoji", "Done \u{1F600}"],
  ["tab", "a\tb"],
  ["carriage return", "a\rb"],
  ["bidi override", "abc‮def"],
  ["non-breaking space", "a b"],
] as const;

describe("isGuardianMessageText", () => {
  it("accepts printable ASCII, newline and the typographic set up to 600 characters", () => {
    expect(isGuardianMessageText(ALLOWED)).toBe(true);
    expect(isGuardianMessageText("x".repeat(600))).toBe(true);
    expect(isGuardianMessageText("x".repeat(601))).toBe(false);
    expect(isGuardianMessageText("")).toBe(false);
  });

  it.each(REFUSED)("refuses %s", (_label, text) => {
    expect(isGuardianMessageText(text)).toBe(false);
  });

  it.each(REFUSED)("every hop refuses %s (central may only emit allowlisted text)", (_label, text) => {
    // Central NFKC-normalizes first (a no-break space becomes a space), so what it emits must pass the same predicate.
    const central = assertSafeUserMessage(text);
    if (central !== null) expect(isGuardianMessageText(central)).toBe(true);
    expect(GuardianMessageRequestSchema.safeParse({ clerkUserId: "user_a", incidentId: "inc-1", text, surface: "vps" }).success).toBe(false);
    expect(GuardianVpsMessageSchema.safeParse({ id: `gmsg_${"a".repeat(32)}`, incidentId: "inc-1", text }).success).toBe(false);
  });

  it("every hop accepts the allowed set", () => {
    // NFKC turns "…" into "..."; the result still passes the shared predicate.
    expect(assertSafeUserMessage(ALLOWED)).toBe(ALLOWED.replace("…", "..."));
    expect(GuardianMessageRequestSchema.safeParse({ clerkUserId: "user_a", incidentId: "inc-1", text: ALLOWED, surface: "vps" }).success).toBe(true);
    expect(GuardianVpsMessageSchema.safeParse({ id: `gmsg_${"a".repeat(32)}`, incidentId: "inc-1", text: ALLOWED }).success).toBe(true);
  });
});
