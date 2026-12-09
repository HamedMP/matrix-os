import { describe, expect, it } from "vitest";
import { redactHandoffText } from "../../../packages/gateway/src/ai-accounts/handoff-text.js";

describe("text passed to a replacement agent or inlined mention", () => {
  it("preserves the task and masks terminal credentials, quoted assignments and private key material", () => {
    const text = [
      "Keep branch feature/payments and run the billing tests.",
      "Fetched with Bearer synthetic-auth-value-1234567",
      'Config: {"client_secret":"synthetic value with spaces"}',
      "Cookie: first=synthetic-cookie-a; second=synthetic-cookie-b",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "synthetic-base64-material",
      "-----END OPENSSH PRIVATE KEY-----",
      "Next: verify the receipt.",
    ].join("\n");
    const safe = redactHandoffText(text);
    expect(safe).toContain("Keep branch feature/payments and run the billing tests.");
    expect(safe).toContain("Next: verify the receipt.");
    expect(safe).not.toContain("synthetic");
  });

  it("removes the remainder of an unfinished key block", () => {
    expect(redactHandoffText("Work saved.\n-----BEGIN PRIVATE KEY-----\nfixture-key-part"))
      .toBe("Work saved.\n[redacted]");
  });

  it("removes an entire unquoted credential containing punctuation", () => {
    const text = "password=fixture-part-one,fixture-part-two;fixture-part-three\nResume the saved task.";
    const safe = redactHandoffText(text);
    expect(safe).not.toContain("fixture-part");
    expect(safe).toContain("Resume the saved task.");
  });

  it("passes printable text to the replacement terminal", () => {
    expect(redactHandoffText("\x1b[31mSaved\x1b[0m\x03\rNext line")).toBe("Saved\nNext line");
  });

  it("scrubs complete tokens before limiting the UTF-8 output", () => {
    const safe = redactHandoffText("修".repeat(2726) + "\nBearer fixture-crosses-the-output-boundary");
    expect(Buffer.byteLength(safe)).toBeLessThanOrEqual(8192);
    expect(safe).not.toContain("fixture");
    expect(safe).not.toContain("�");
    expect(safe).toContain("修");
  });

  it("preserves ordinary long lines and bounds both the scan and the output", () => {
    expect(redactHandoffText("z".repeat(9000))).toBe("z".repeat(8192));
    expect(redactHandoffText("z".repeat(65537))).toBe("[excerpt too large]");
  });
});
