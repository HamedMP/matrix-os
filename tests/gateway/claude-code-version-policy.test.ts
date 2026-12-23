import { describe, expect, it } from "vitest";
import {
  claudeCodeHarnessRevision, claudeHarnessRevisionCovers, claudeHarnessRevisionPatch, isNativeClaudeCodeVersion, isRoutineClaudeCodeVersion,
  parseClaudeCodeVersionOutput,
} from "../../packages/gateway/src/chat/claude-code-version.js";

// Builds whose live initialize handshake (hooks_applied ACK, version echo, empty mcp_set_servers) was
// probed against the real CLI on 2026-12-02 (2.1.356: 2026-12-22). The policy accepts the whole 2.1 family from the floor on.
const PROBED = ["2.1.317", "2.1.325", "2.1.326", "2.1.327", "2.1.328", "2.1.329", "2.1.330", "2.1.331", "2.1.332", "2.1.333", "2.1.334", "2.1.356"];

describe("Claude Code version policy", () => {
  it.each(PROBED)("qualifies the probed native build %s", version => {
    expect(isNativeClaudeCodeVersion(version)).toBe(true);
    expect(isRoutineClaudeCodeVersion(version)).toBe(true);
  });
  it.each(["2.1.318", "2.1.400", "2.1.9999"])("qualifies a later build %s of the reviewed family", version => {
    expect(isNativeClaudeCodeVersion(version)).toBe(true);
  });
  it.each([
    "2.1.316", "2.1.0", "2.0.999", "2.2.0", "3.0.0", "9.0.0", "", " 2.1.334", "2.1.334 ", "2.1.334-beta", "2.1", "2.1.0334",
    "v2.1.334", "2.1.334 (Claude Code)", "2.1.1234567", undefined, null, 2.1, {},
  ])("fails closed for %j", version => {
    expect(isNativeClaudeCodeVersion(version)).toBe(false);
  });
  it("keeps the two reviewed pre-floor routine builds and nothing else below the floor", () => {
    for (const version of ["2.1.240", "2.1.280"]) {
      expect(isRoutineClaudeCodeVersion(version)).toBe(true);
      expect(isNativeClaudeCodeVersion(version)).toBe(false);
    }
    for (const version of ["2.1.239", "2.1.279", "2.1.281", "2.1.316", "2.2.0", "garbage"]) expect(isRoutineClaudeCodeVersion(version)).toBe(false);
  });
  it("parses only the exact `--version` line", () => {
    expect(parseClaudeCodeVersionOutput("2.1.334 (Claude Code)\n")).toBe("2.1.334");
    expect(parseClaudeCodeVersionOutput("2.1.317 (Claude Code)")).toBe("2.1.317");
    for (const output of ["", "unknown\n", "2.1.334\n", "2.1.334 (Claude Code)\nextra\n", "2.1.334 (Claude)\n", "x2.1.334 (Claude Code)", "2.1.334 (Claude Code) "])
      expect(parseClaudeCodeVersionOutput(output)).toBeNull();
  });
  it("records the observed build as the harness revision", () => {
    expect(claudeCodeHarnessRevision("2.1.334")).toBe("claude-code-2.1.334");
    expect(() => claudeCodeHarnessRevision("2.1.316")).toThrow();
  });
  it("lets a reviewed revision cover later builds of its family only", () => {
    expect(claudeHarnessRevisionCovers("claude-code-2.1.317", "claude-code-2.1.317")).toBe(true);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.317", "claude-code-2.1.334")).toBe(true);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.334", "claude-code-2.1.317")).toBe(false);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.317", "claude-code-2.2.0")).toBe(false);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.300", "claude-code-2.1.334")).toBe(false);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.317", "codex-2.1.334")).toBe(false);
    expect(claudeHarnessRevisionCovers("pi-2.1.317", "claude-code-2.1.334")).toBe(false);
    expect(claudeHarnessRevisionCovers("claude-code-2.1.317", "claude-code-2.1.334x")).toBe(false);
    expect(claudeHarnessRevisionPatch("claude-code-2.1.330")).toBe(330);
    for (const revision of ["claude-code-2.1.316", "claude-code-2.2.0", "reviewed-build-1", "codex-2.1.330"]) expect(claudeHarnessRevisionPatch(revision)).toBeNull();
  });
});
