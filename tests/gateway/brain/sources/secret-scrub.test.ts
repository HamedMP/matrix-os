import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { scrubSecrets } from "../../../../packages/gateway/src/brain/sources/secret-scrub.js";

// Fake secrets are assembled at runtime so no token-shaped literal sits in the source (secret scanners).
const fake = (...parts: string[]) => parts.join("");

describe("terminal secret scrubber (7A-L6)", () => {
  it("removes API keys, tokens and credentials, keeping the surrounding text", () => {
    const secrets = {
      openai: fake("sk-", "proj-", "abcdefghijklmnopqrstuvwxyz0123456789"),
      jwt: fake("eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJ", "zdWIiOiIxMjMifQ", ".", "abcdefghijklmnop"),
      github: fake("gh", "p_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"),
      slack: fake("xo", "xb-", "1234567890", "-", "abcdefghijklmnop"),
      aws: fake("AK", "IA", "ABCDEFGHIJKLMNOP"),
    };
    const input = [
      `export OPENAI_API_KEY=${secrets.openai}`,
      `curl -H 'Authorization: Bearer ${secrets.jwt}' https://api.example.com`,
      `gh auth: ${secrets.github}`,
      `slack ${secrets.slack}`,
      `aws ${secrets.aws}`,
      "password=hunter2hunter2",
      "postgres://matrix:s3cretpass@db.internal:5432/app",
    ].join("\n");
    const out = scrubSecrets(input);
    for (const secret of [...Object.values(secrets), "hunter2hunter2", "s3cretpass"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("export OPENAI_API_KEY=");
    expect(out).toContain("https://api.example.com");
    expect(out).toContain("[redacted]");
  });

  it("shortens home paths so user names and private folders do not leak", () => {
    expect(scrubSecrets("cd /home/alice/projects/secret-plan && ls /Users/bob/Desktop")).toBe("cd ~/projects/secret-plan && ls ~/Desktop");
  });

  it("leaves ordinary terminal output alone", () => {
    const text = "npm test\n✓ 42 passed in 1.2s\ngit commit -m 'fix: tokenizer edge case'";
    expect(scrubSecrets(text)).toBe(text);
  });

  it("never returns a known secret shape, whatever surrounds it", () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), fc.stringMatching(/^[A-Za-z0-9]{32}$/), (before, after, body) => {
      const out = scrubSecrets(`${before} sk-${body} ${after}`);
      return !out.includes(`sk-${body}`);
    }));
  });
});
