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

  // Ruling R22: user messages are English-only, so after NFKC only
  // printable ASCII, newline and a few typographic characters may appear.
  it.each([
    ["fullwidth dot", "Visit evil\uFF0Ecom now."],
    ["ideographic full stop", "Visit evil\u3002com now."],
    ["halfwidth ideographic full stop", "Visit evil\uFF61com now."],
    ["one dot leader", "Visit evil\u2024com now."],
    ["zero-width space", "Visit evil\u200B.com now."],
    ["zero-width joiner alone", "Hello\u200Dthere"],
    ["right-to-left override", "Hello \u202Eereht"],
    ["bidi isolate", "Hello \u2066there\u2069"],
    ["byte order mark", "Hello\uFEFF there"],
    ["all-Cyrillic host", "Visit \u0435\u0432\u0438\u043B.\u0441\u043E\u043C now."],
    ["IDN host", "Visit \u043F\u0440\u0438\u043C\u0435\u0440.\u0440\u0444 now."],
    ["combining mark after a dot", "Visit evil.\u0323com now."],
    ["dot operator", "Visit evil\u22C5com now."],
    ["bullet operator", "Visit evil\u2219com now."],
    ["word separator middle dot", "Visit evil\u2E31com now."],
    ["raised dot", "Visit evil\u2E33com now."],
    ["Armenian full stop", "Visit evil\u0589com now."],
    ["Devanagari danda", "Visit evil\u0964com now."],
    ["Cyrillic dot", "Visit evil\uA60Ecom now."],
    ["CJK sentence", "\u4F60\u7684\u7535\u8111\u6B63\u5728\u542F\u52A8\u3002"],
  ])("rejects a character outside the allowlist: %s", (_label, text) => {
    expect(assertSafeUserMessage(text)).toBeNull();
  });

  it("accepts plain English with curly quotes, dashes and an ellipsis, and version-like numbers", () => {
    const text = "\u201CAlmost there\u201D \u2014 your computer\u2019s setup is 90% done\u2026 check back in 1.5 minutes (v0.1.32, 10:30) \u2013 thanks.";
    // NFKC folds the ellipsis to "..."; the result is what gets sent.
    expect(assertSafeUserMessage(text)).toBe(text.normalize("NFKC"));
    expect(assertSafeUserMessage("Line one.\nLine two.")).toBe("Line one.\nLine two.");
  });

  it("returns the NFKC-normalized text", () => {
    expect(assertSafeUserMessage("\uFF28\uFF45\uFF4C\uFF4C\uFF4F, your computer is starting.")).toBe("Hello, your computer is starting.");
  });

  it("rejects tabs and other control characters", () => {
    expect(assertSafeUserMessage("Hello\tthere")).toBeNull();
    expect(assertSafeUserMessage("Hello\u0007there")).toBeNull();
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
