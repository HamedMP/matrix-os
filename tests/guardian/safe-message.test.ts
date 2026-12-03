import { describe, expect, it } from "vitest";
import { assertSafeUserMessage } from "../../packages/guardian/src/agent/safe-message.js";

// A user message goes to a person who is stuck. Each rule below blocks one
// way an agent run could leak internals or phish: provider names, paths,
// foreign links, stack traces, emails, markup, or an essay.

describe("assertSafeUserMessage", () => {
  it("passes a short plain message, trimmed", () => {
    expect(assertSafeUserMessage("  Your Matrix computer is still starting. We are on it.  "))
      .toBe("Your Matrix computer is still starting. We are on it.");
  });

  it("allows links to app.matrix-os.com only", () => {
    expect(assertSafeUserMessage("Open https://app.matrix-os.com/runtime to continue.")).toBe("Open https://app.matrix-os.com/runtime to continue.");
    expect(assertSafeUserMessage("See https://evil.example/login")).toBeNull();
    expect(assertSafeUserMessage("See https://app.matrix-os.com.evil.example/x")).toBeNull();
    expect(assertSafeUserMessage("See http://app.matrix-os.com/runtime")).toBeNull();
    expect(assertSafeUserMessage("See https://user@app.matrix-os.com/runtime")).toBeNull();
    expect(assertSafeUserMessage("See www.evil.example now")).toBeNull();
  });

  it.each(["Anthropic", "OPENAI", "clerk", "Stripe", "hetzner", "Cloudflare", "postgres", "PostgreSQL"])(
    "rejects the provider name %s",
    name => {
      expect(assertSafeUserMessage(`Something went wrong with ${name} during setup.`)).toBeNull();
    },
  );

  it("matches provider names on word boundaries only", () => {
    expect(assertSafeUserMessage("Your stripes look great.")).not.toBeNull();
  });

  it("rejects file paths", () => {
    expect(assertSafeUserMessage("Check /opt/matrix/app for details.")).toBeNull();
    expect(assertSafeUserMessage("Look in C:\\Users\\me\\ please.")).toBeNull();
    expect(assertSafeUserMessage("Edit ~/.bashrc and retry.")).toBeNull();
  });

  it("rejects stack-trace fragments", () => {
    expect(assertSafeUserMessage("It failed at handler (server.ts:42:7) sorry.")).toBeNull();
    expect(assertSafeUserMessage("TypeError: cannot read x")).toBeNull();
    expect(assertSafeUserMessage("Error: boom")).toBeNull();
  });

  it("rejects email addresses", () => {
    expect(assertSafeUserMessage("Write to help@matrix-os.com for help.")).toBeNull();
  });

  it("rejects markdown links and HTML", () => {
    expect(assertSafeUserMessage("Click [here](https://app.matrix-os.com/runtime).")).toBeNull();
    expect(assertSafeUserMessage("Hello <b>there</b>")).toBeNull();
    expect(assertSafeUserMessage("<script>alert(1)</script>")).toBeNull();
  });

  it("rejects text over 600 characters and empty text", () => {
    expect(assertSafeUserMessage("a".repeat(600))).toBe("a".repeat(600));
    expect(assertSafeUserMessage("a".repeat(601))).toBeNull();
    expect(assertSafeUserMessage("   ")).toBeNull();
  });
});
