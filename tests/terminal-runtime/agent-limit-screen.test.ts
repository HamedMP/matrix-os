// Detects: a terminal agent stopped at an account limit (Claude Code's "You've hit
// your weekly limit · resets…", Codex's usage-limit message) going unnoticed, so the
// account pool never switches or waits (spec 2772 tab limit producer, spec 2792 LC-19).
//
// Fixture provenance: each limit line is verbatim. Claude Code lines were captured
// from this machine's Claude Code sessions (Dec 2026); Codex lines are the message
// templates in the installed Codex 0.175.0 binary. The surrounding screen chrome is a
// reconstruction of each TUI's bottom area.
import { describe, expect, it } from "vitest";
import { detectAgentLimit } from "../../packages/terminal-runtime/src/agent-detection/limit-screen.js";

const BERLIN = "Europe/Berlin";
// 2026-12-10 10:30 UTC = 11:30 in Berlin.
const NOW = Date.UTC(2026, 11, 10, 10, 30);

const claudeScreen = (line: string) => [
  "● Updated the relay tests; running them now.",
  "",
  `  ⎿  ${line}`,
  "",
  "╭──────────────────────────────────────────────────────────────╮",
  "│ >                                                            │",
  "╰──────────────────────────────────────────────────────────────╯",
  "  ? for shortcuts",
].join("\n");

const codexScreen = (lines: string[]) => [
  "• Ran pnpm exec vitest run tests/gateway/terminal-credit-relay.test.ts",
  "",
  ...lines.map((line) => `■ ${line}`),
  "",
  "▌ Ask Codex to do anything",
  "  ⏎ send   ⇧⏎ newline   ⌃T transcript   ⌃C quit",
].join("\n");

describe("detectAgentLimit", () => {
  it("reads Claude Code's weekly limit with a dated reset", () => {
    const screen = claudeScreen("You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin) · out of usage credits");
    expect(detectAgentLimit(screen, { agent: "claude", nowMs: NOW })).toEqual({
      agent: "claude",
      window: "week",
      // 02:00 CET = 01:00 UTC.
      resetsAt: "2026-12-15T01:00:00.000Z",
      line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin) · out of usage credits",
    });
  });

  it("reads Claude Code's 5-hour limit with a same-day reset", () => {
    const screen = claudeScreen("You've hit your 5-hour limit · resets 1:50pm (Europe/Berlin)");
    expect(detectAgentLimit(screen, { agent: "claude", nowMs: NOW })).toMatchObject({
      window: "5h", resetsAt: "2026-12-10T12:50:00.000Z",
    });
  });

  it("rolls a reset time that already passed today over to tomorrow", () => {
    const screen = claudeScreen("You've hit your 5-hour limit · resets 12am (Europe/Berlin)");
    expect(detectAgentLimit(screen, { agent: "claude", nowMs: NOW })).toMatchObject({
      window: "5h", resetsAt: "2026-12-10T23:00:00.000Z",
    });
  });

  it("keeps a limit whose window or reset it cannot read, with nulls", () => {
    const screen = claudeScreen("You've hit your usage limit");
    expect(detectAgentLimit(screen, { agent: "claude", nowMs: NOW })).toMatchObject({ window: "unknown", resetsAt: null });
    const badZone = claudeScreen("You've hit your 5-hour limit · resets 1:50pm (Mars/Olympus)");
    expect(detectAgentLimit(badZone, { agent: "claude", nowMs: NOW })).toMatchObject({ window: "5h", resetsAt: null });
  });

  it("reads Codex's usage limit and its retry time in the machine's zone, across a wrapped line", () => {
    const screen = codexScreen([
      "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit",
      "https://chatgpt.com/settings/usage to purchase more credits or try again at 3:42 PM.",
    ]);
    expect(detectAgentLimit(screen, { agent: "codex", nowMs: NOW, timeZone: BERLIN })).toEqual({
      agent: "codex",
      window: "unknown",
      resetsAt: "2026-12-10T14:42:00.000Z",
      line: "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:42 PM.",
    });
    const dated = codexScreen(["You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 12 9:05 AM."]);
    expect(detectAgentLimit(dated, { agent: "codex", nowMs: NOW, timeZone: BERLIN })).toMatchObject({
      resetsAt: "2026-12-12T08:05:00.000Z",
    });
  });

  it("ignores a limit line that has scrolled up out of the agent's last message", () => {
    const later = [
      claudeScreen("You've hit your 5-hour limit · resets 1:50pm (Europe/Berlin)"),
      ...Array.from({ length: 14 }, (_, index) => `● step ${index + 1} done`),
      "╭──────────────────────────────────────────────────────────────╮",
      "│ >                                                            │",
      "╰──────────────────────────────────────────────────────────────╯",
    ].join("\n");
    expect(detectAgentLimit(later, { agent: "claude", nowMs: NOW })).toBeNull();
  });

  it("matches only the agent that prints the message", () => {
    const screen = claudeScreen("You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)");
    expect(detectAgentLimit(screen, { agent: "pi", nowMs: NOW })).toBeNull();
    expect(detectAgentLimit(screen, { agent: null, nowMs: NOW })).toBeNull();
    // A shell quoting the sentence is not Codex at a limit.
    expect(detectAgentLimit("$ echo \"You’ve hit your usage limit.\"\nYou’ve hit your usage limit.\n$ ", { agent: "codex", nowMs: NOW })).toBeNull();
  });
});
