import { describe, expect, it } from "vitest";

import {
  extractTrustedTerminalAuthLink,
  mayContainTerminalAuthLink,
  scanTerminalAuthOutput,
} from "../../shell/src/components/terminal/terminal-links.js";

describe("terminal auth links", () => {
  it("extracts a trusted Claude Code OAuth URL from ANSI terminal output", () => {
    const raw = [
      "\u001b[36mOpen this URL:\u001b[0m ",
      "https://claude.ai/oauth/authorize?response_type=code&client_id=claude-cli&state=state_123",
    ].join("");

    expect(extractTrustedTerminalAuthLink(raw)).toEqual({
      provider: "claude",
      providerLabel: "Claude Code",
      url: "https://claude.ai/oauth/authorize?response_type=code&client_id=claude-cli&state=state_123",
    });
  });

  it("rejects legacy Claude OAuth URLs for an unexpected client or callback", () => {
    expect(extractTrustedTerminalAuthLink(
      "https://claude.ai/oauth/authorize?response_type=code&client_id=attacker-client&state=state_123",
    )).toBeNull();
    expect(extractTrustedTerminalAuthLink(
      "https://claude.ai/oauth/authorize?response_type=code&client_id=claude-cli&state=state_123&redirect_uri=https%3A%2F%2Fevil.example%2Fcallback",
    )).toBeNull();
  });

  it("extracts the current Claude Code PKCE login URL", () => {
    const challenge = "A".repeat(43);
    const raw = [
      "https://claude.com/cai/oauth/authorize?code=true",
      "&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e",
      "&response_type=code",
      "&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
      `&code_challenge=${challenge}&code_challenge_method=S256`,
      "&state=state_456",
    ].join("");

    expect(mayContainTerminalAuthLink(raw)).toBe(true);
    expect(extractTrustedTerminalAuthLink(raw)).toEqual({
      provider: "claude",
      providerLabel: "Claude Code",
      url: raw,
    });
  });

  it("extracts the short login link printed by Claude Code 2.1.353 and later", () => {
    const url = `https://claude.ai/oauth/authorize?z-${"A".repeat(43)}`;
    const raw = `visit:\r\n\u001b]8;;${url}\u0007\u001b[94m${url}\u001b[39m\u001b]8;;\u0007\r\nPaste code here if prompted > `;

    expect(extractTrustedTerminalAuthLink(raw)).toEqual({ provider: "claude", providerLabel: "Claude Code", url });
    for (const invalid of [url.slice(0, -1), `${url}A`, `${url}&redirect_uri=https%3A%2F%2Fevil.example`, url.replace("claude.ai", "claude.com")]) {
      expect(extractTrustedTerminalAuthLink(invalid)).toBeNull();
    }
  });

  it("rejects a current Claude Code URL with an untrusted callback", () => {
    const raw = [
      "https://claude.com/cai/oauth/authorize?code=true",
      "&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e",
      "&response_type=code",
      "&redirect_uri=https%3A%2F%2Fevil.example%2Fcallback",
      `&code_challenge=${"A".repeat(43)}&code_challenge_method=S256`,
      "&state=state_456",
    ].join("");

    expect(extractTrustedTerminalAuthLink(raw)).toBeNull();
  });

  it("rejects a current Claude Code URL with an unexpected OAuth client", () => {
    const raw = [
      "https://claude.com/cai/oauth/authorize?code=true",
      "&client_id=attacker-client",
      "&response_type=code",
      "&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
      `&code_challenge=${"A".repeat(43)}&code_challenge_method=S256`,
      "&state=state_456",
    ].join("");

    expect(extractTrustedTerminalAuthLink(raw)).toBeNull();
  });

  it("extracts the Codex device login URL", () => {
    const raw = "Go to https://auth.openai.com/codex/device and enter the code shown below.";

    expect(extractTrustedTerminalAuthLink(raw)).toEqual({
      provider: "codex",
      providerLabel: "Codex",
      url: "https://auth.openai.com/codex/device",
    });
  });

  it("rejects an unbound Codex browser OAuth URL", () => {
    const raw = [
      "https://auth.openai.com/oauth/authorize?response_type=code",
      "&client_id=app_EMoamEEZ73f0CkXaXp7hrann&state=state_456",
      "&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
      `&code_challenge=${"A".repeat(43)}&code_challenge_method=S256`,
    ].join("");

    expect(extractTrustedTerminalAuthLink(raw)).toBeNull();
  });

  it("rejects lookalike hosts, credentials, fragments, and untrusted Codex paths", () => {
    const unsafe = [
      "https://claude.ai.evil.example/oauth/authorize?response_type=code&client_id=x&state=y",
      "https://claude.com.evil.example/cai/oauth/authorize?response_type=code&client_id=x&state=y",
      "https://auth.openai.com.evil.example/codex/device",
      "https://user:pass@auth.openai.com/codex/device",
      "https://auth.openai.com/codex/device#token",
      "https://auth.openai.com/account",
    ];

    for (const raw of unsafe) {
      expect(extractTrustedTerminalAuthLink(raw)).toBeNull();
    }
  });

  it("requires the expected OAuth parameters", () => {
    expect(extractTrustedTerminalAuthLink(
      "https://claude.ai/oauth/authorize?response_type=code&client_id=claude-cli",
    )).toBeNull();
    expect(extractTrustedTerminalAuthLink(
      "https://auth.openai.com/oauth/authorize?response_type=token&client_id=codex&state=state_123",
    )).toBeNull();
    expect(extractTrustedTerminalAuthLink(
      "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&state=state_123&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
    )).toBeNull();
  });

  it("cheaply identifies output worth scanning without matching unrelated links", () => {
    expect(mayContainTerminalAuthLink("Open https://claude.ai/oauth/authorize?..."))
      .toBe(true);
    expect(mayContainTerminalAuthLink("Open https://auth.openai.com/codex/device"))
      .toBe(true);
    expect(mayContainTerminalAuthLink("Open https://example.com/docs"))
      .toBe(false);
  });

  it("retains an incomplete auth URL until a later PTY chunk completes it", () => {
    const firstChunk = "Go to https://auth.openai.com/codex/";
    const firstScan = scanTerminalAuthOutput(firstChunk);

    expect(firstScan).toEqual({ link: null, bufferedOutput: firstChunk });

    const secondScan = scanTerminalAuthOutput(`${firstScan.bufferedOutput}device`);
    expect(secondScan).toEqual({
      link: {
        provider: "codex",
        providerLabel: "Codex",
        url: "https://auth.openai.com/codex/device",
      },
      bufferedOutput: "",
    });
  });
});
