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

  it("rejects scheme-less domains, IP addresses and look-alike hosts", () => {
    expect(assertSafeUserMessage("Visit matrix-os-help.com to fix it.")).toBeNull();
    expect(assertSafeUserMessage("Go to app.matrix-os.com.evil.io/login now.")).toBeNull();
    expect(assertSafeUserMessage("Open evil.com/x please.")).toBeNull();
    expect(assertSafeUserMessage("Open app.matrix-os.com/runtime please.")).toBeNull();
    expect(assertSafeUserMessage("Connect to 203.0.113.7 now.")).toBeNull();
    expect(assertSafeUserMessage("Go to https://app.matrix-os.com.evil.io now.")).toBeNull();
    expect(assertSafeUserMessage("Connect to 2001:db8::1 now.")).toBeNull();
    // Abbreviations, decimals and clock times are not hosts.
    expect(assertSafeUserMessage("It started at 10:30:00 today.")).not.toBeNull();
    expect(assertSafeUserMessage("This can take 1.5 minutes, e.g. while it boots.")).not.toBeNull();
  });

  it("normalizes text first, so look-alike dots, invisible characters and IDN hosts cannot hide a domain", () => {
    expect(assertSafeUserMessage("Visit evil\uFF0Ecom now.")).toBeNull();
    expect(assertSafeUserMessage("Visit evil\u3002com now.")).toBeNull();
    expect(assertSafeUserMessage("Visit evil\uFF61com now.")).toBeNull();
    expect(assertSafeUserMessage("Visit evil\u2024com now.")).toBeNull();
    expect(assertSafeUserMessage("Visit evil\u200B.com now.")).toBeNull();
    expect(assertSafeUserMessage("Visit \u0435\u0432\u0438\u043B.\u0441\u043E\u043C now.")).toBeNull();
    expect(assertSafeUserMessage("Visit пример.рф now.")).toBeNull();
  });

  it("rejects format and bidi control characters anywhere", () => {
    expect(assertSafeUserMessage("Hello\u200Bthere")).toBeNull();
    expect(assertSafeUserMessage("Hello \u202Eereht")).toBeNull();
    expect(assertSafeUserMessage("Hello \u2066there\u2069")).toBeNull();
    expect(assertSafeUserMessage("Hello\uFEFF there")).toBeNull();
  });

  it("returns the normalized text and still accepts ordinary non-English messages", () => {
    expect(assertSafeUserMessage("Ｈｅｌｌｏ, your computer is starting.")).toBe("Hello, your computer is starting.");
    expect(assertSafeUserMessage("Ваш компьютер запускается. Это займёт пару минут.")).not.toBeNull();
  });

  it("forbids query strings and fragments on the allowed link", () => {
    expect(assertSafeUserMessage("Open https://app.matrix-os.com/runtime?next=https://evil.io")).toBeNull();
    expect(assertSafeUserMessage("Open https://app.matrix-os.com/runtime?x=1")).toBeNull();
    expect(assertSafeUserMessage("Open https://app.matrix-os.com/runtime#evil")).toBeNull();
    expect(assertSafeUserMessage("Open https://app.matrix-os.com.")).toBe("Open https://app.matrix-os.com.");
  });

  it.each([
    "sk-ant-api03-abcdefghijklmnop", "pk_live_abcdefghijklmnop", "ghp_abcdefghijklmnopqrstuvwxyz0123",
    "xoxb-1234567890-abcdefgh", "xoxp-1234567890-abcdefgh", "AKIAIOSFODNN7EXAMPLE",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl",
    "0123456789abcdef0123456789abcdef", "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MTIzNDU2",
  ])("rejects the secret-shaped token %s", token => {
    expect(assertSafeUserMessage(`Your code is ${token} thanks`)).toBeNull();
  });

  it.each(["Google", "GCP", "PostHog", "loki", "Grafana", "Vercel", "hcloud", "Neon"])(
    "rejects the vendor name %s",
    name => {
      expect(assertSafeUserMessage(`We saw a problem in ${name} today.`)).toBeNull();
    },
  );

  it("rejects text over 600 characters and empty text", () => {
    const exactly600 = `${Array.from({ length: 120 }, () => "abcd").join(" ")}!`;
    expect(exactly600).toHaveLength(600);
    expect(assertSafeUserMessage(exactly600)).toBe(exactly600);
    expect(assertSafeUserMessage(`${exactly600}!`)).toBeNull();
    expect(assertSafeUserMessage("   ")).toBeNull();
  });
});
