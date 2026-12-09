// Detects: Codex, OpenCode and Pi in herdr-engine terminals never reporting
// state (the bridge only wrote Zellij status files), so they read idle while
// working or blocked (spec 2772 agent-status S5).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerAgentBridges } from "../../packages/gateway/src/shell/agent-session-bridges.js";
import { encodeProgramStatus } from "../../packages/contracts/src/terminal-agent-status.js";
import { programStatusForHook } from "../../packages/gateway/src/shell/agent-session-bridge-cli.js";

const herdr = { HC_TERMINAL_ID: "t12" };

describe("encodeProgramStatus (herdr-core Status::encode)", () => {
  it("writes the 7501 fields herdr-core parses, base64 for text", () => {
    expect(encodeProgramStatus({ state: "blocked", kind: "permission", app: "codex", msg: "Apply?" }))
      .toBe("\u001b]7501;state=blocked:kind=permission:app=codex:msg=QXBwbHk/\u001b\\");
    expect(encodeProgramStatus({ state: "working", app: "pi" })).toBe("\u001b]7501;state=working:app=pi\u001b\\");
  });

  it("refuses words and apps that could break the sequence", () => {
    expect(() => encodeProgramStatus({ state: "working:x" })).toThrow();
    expect(() => encodeProgramStatus({ state: "idle", app: "a\u001bb" })).toThrow();
  });
});

describe("OpenCode plugin and Pi extension in hc terminals", () => {
  it("emit in an hc terminal and keep the terminal so the bridge can write 7501", async () => {
    const root = await mkdtemp(join(tmpdir(), "matrix-bridge-osc-"));
    try {
      await registerAgentBridges({ homePath: root, command: "/opt/matrix/bin/matrix-agent-bridge" });
      const plugin = await readFile(join(root, ".config", "opencode", "plugins", "matrix-session-metadata.js"), "utf8");
      expect(plugin).toContain("if (!process.env.ZELLIJ_SESSION_NAME && !process.env.HC_TERMINAL_ID) return;");
      expect(plugin).toContain("detached: !process.env.HC_TERMINAL_ID");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("programStatusForHook", () => {
  it("reports Codex turns from its hooks in an hc terminal", () => {
    expect(programStatusForHook("codex", "UserPromptSubmit", {}, herdr)).toBe("\u001b]7501;state=working:app=codex\u001b\\");
    expect(programStatusForHook("codex", "Stop", {}, herdr)).toBe("\u001b]7501;state=done:app=codex\u001b\\");
  });

  it("marks a permission request as blocked with its kind", () => {
    expect(programStatusForHook("codex", "PermissionRequest", {}, herdr)).toContain("state=blocked:kind=permission:app=codex");
  });

  it("leaves Claude Code alone (it speaks 7501 itself) and does nothing outside hc", () => {
    expect(programStatusForHook("claude", "Stop", {}, herdr)).toBeNull();
    expect(programStatusForHook("codex", "Stop", {}, {})).toBeNull();
    expect(programStatusForHook("codex", "SomethingElse", {}, herdr)).toBeNull();
  });
});
