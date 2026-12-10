// Detects: a terminal agent at a usage limit offering no way to another account, the
// action showing for other needs-you reasons, or opening the pool for the wrong harness
// (launch decision: 'Choose another account' opens Settings › Account pool, no relaunch).
import { describe, expect, it, vi } from "vitest";
import { resolveTerminalAgentStatus } from "../../packages/contracts/src/terminal-agent-status.js";
import { presenceActivity, presenceFromAgentStatus, presenceLimitAction } from "../../packages/ui/src/studio/model/terminal-presence.js";
import { createStudioHost, openAccountPool } from "../../packages/ui/src/studio/registry/studio-host.js";

const NOW = 1_796_900_000_000;
const limit = {
  agent: "claude" as const, window: "week" as const, resetsAt: "2026-12-15T01:00:00.000Z",
  line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)",
  episodeId: "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f", observedAtMs: NOW,
};

describe("presenceLimitAction", () => {
  it("offers 'Choose another account' for the agent's pool harness at a usage limit", () => {
    const claude = presenceFromAgentStatus(resolveTerminalAgentStatus({
      foreground: { name: "claude", pid: 1 }, limit, observedAtMs: NOW,
    }, { nowMs: NOW }));
    expect(claude).toMatchObject({ status: "needs-you", kind: "limit", limit: { window: "week", resetsAt: "2026-12-15T01:00:00.000Z" } });
    expect(presenceLimitAction(claude)).toEqual({ label: "Choose another account", harness: "claude" });
    expect(presenceLimitAction({ agent: "codex", status: "needs-you", kind: "limit", activity: null })).toEqual({ label: "Choose another account", harness: "codex" });
  });

  it("offers nothing for other needs-you reasons, a running agent, or an agent outside the pool", () => {
    expect(presenceLimitAction({ agent: "claude", status: "needs-you", kind: "permission", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: "claude", status: "working", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: "gemini", status: "needs-you", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: null, status: "needs-you", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction(null)).toBeNull();
  });
});

describe("openAccountPool", () => {
  it("opens Settings › Agents & providers at the harness's Account pool through the bound host", () => {
    const handle = createStudioHost();
    const opened: unknown[] = [];
    handle.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    openAccountPool("codex", handle.host);
    expect(opened).toEqual([["agents-providers", { pool: "codex" }]]);
  });

  it("queues before Studio binds and drops a malformed harness instead of passing it on", () => {
    const handle = createStudioHost();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    openAccountPool("claude", handle.host);
      // @ts-expect-error Exercise an untyped caller passing a malformed harness.
      handle.host.openSettings("agents-providers", { pool: "../evil" });
    const opened: unknown[] = [];
    handle.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    expect(opened).toEqual([["agents-providers", { pool: "claude" }], ["agents-providers", undefined]]);
    warn.mockRestore();
  });
});

describe("presenceActivity at a usage limit", () => {
  const at = { nowMs: Date.UTC(2026, 11, 10, 10, 30), timeZone: "Europe/Berlin", locale: "en-US" };

  it("says when the limit resets, compactly, from the parsed time instead of the agent's long line", () => {
    const codex = {
      status: "needs-you" as const, kind: "limit" as const,
      activity: "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:42 PM.",
      limit: { window: "unknown" as const, resetsAt: "2026-12-10T14:42:00.000Z" },
    };
    expect(presenceActivity(codex, at)).toBe("Usage limit · resets 3:42 PM");
    const weekly = { ...codex, limit: { window: "week" as const, resetsAt: "2026-12-15T01:00:00.000Z" } };
    expect(presenceActivity(weekly, at)).toBe("Usage limit · resets Dec 15, 2:00 AM");
  });

  it("falls back to the agent's line when the reset time is unknown, and leaves other states alone", () => {
    expect(presenceActivity({ status: "needs-you", kind: "limit", activity: "You've hit your usage limit", limit: { window: "unknown", resetsAt: null } }, at))
      .toBe("Usage limit · You've hit your usage limit");
    expect(presenceActivity({ status: "needs-you", kind: "permission", activity: "rm -rf dist" }, at)).toBe("Needs approval · rm -rf dist");
  });
});
