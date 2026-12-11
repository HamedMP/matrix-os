import { mkdtemp, open, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeOrderedCodexAction } from "../../packages/gateway/src/shell/codex-terminal-action-order.js";

type Event = Parameters<typeof writeOrderedCodexAction>[0];

async function withWriter(test: (fixture: {
  write(event: Event, tool: string, text: string, turn?: string, command?: string, name?: string): Promise<void>;
  terminalOutput(): Promise<string>;
  ledgerContents(): Promise<string>;
}) => Promise<void>): Promise<void> {
  const runtime = await mkdtemp(join(tmpdir(), "matrix-codex-order-"));
  const path = join(runtime, "captured-terminal");
  const fd = await open(path, "wx", 0o600);
  vi.stubEnv("XDG_RUNTIME_DIR", runtime);
  try {
    await test({
      write: (event, tool, text, turn = "same-turn", command = "private-command", name = "Bash") => writeOrderedCodexAction(event, {
        hook_event_name: event, session_id: "private-session", turn_id: turn, tool_use_id: tool,
        tool_name: name, tool_input: { command },
      }, fd, text),
      terminalOutput: () => readFile(path, "utf8"),
      async ledgerContents() {
        const directory = join(runtime, "matrix-codex-actions");
        const names = (await readdir(directory)).filter(name => /^[a-f0-9]{3}$/.test(name));
        expect(names).toHaveLength(1);
        return readFile(join(directory, names[0]!), "utf8");
      },
    });
  } finally {
    vi.unstubAllEnvs();
    await fd.close();
    await rm(runtime, { recursive: true, force: true });
  }
}

describe.runIf(process.platform === "linux")("Codex asynchronous action ordering", () => {
  it("drops a start that arrives after its exact command has finished", async () => {
    await withWriter(async fixture => {
      await fixture.write("PostToolUse", "private-tool", "clear|");
      await fixture.write("PreToolUse", "private-tool", "stale|");
      expect(await fixture.terminalOutput()).toBe("clear|");
      expect(await fixture.ledgerContents()).not.toMatch(/private-tool|private-session|same-turn|stale/);
    });
  });

  it("keeps the active tool when another tool finishes", async () => {
    await withWriter(async fixture => {
      await fixture.write("PreToolUse", "first", "first|");
      await fixture.write("PreToolUse", "second", "second|");
      await fixture.write("PostToolUse", "first", "premature-clear|");
      await fixture.write("PostToolUse", "second", "clear|");
      expect(await fixture.terminalOutput()).toBe("first|second|clear|");
    });
  });

  it("keeps permission and completion reports ahead of delayed starts in the same turn", async () => {
    await withWriter(async fixture => {
      await fixture.write("PermissionRequest", "", "blocked|");
      await fixture.write("PreToolUse", "pending", "stale|");
      await fixture.write("Stop", "", "done|");
      await fixture.write("PreToolUse", "after-stop", "stale|");
      await fixture.write("PreToolUse", "after-stop", "fresh|", "next-turn");
      expect(await fixture.terminalOutput()).toBe("blocked|done|fresh|");
    });
  });

  it("reports a distinct later tool in the same turn after the approved tool completes", async () => {
    await withWriter(async fixture => {
      await fixture.write("PermissionRequest", "", "blocked|");
      await fixture.write("PreToolUse", "approved", "stale|");
      await fixture.write("PostToolUse", "approved", "clear|");
      await fixture.write("PreToolUse", "approved", "stale|");
      await fixture.write("PreToolUse", "later", "later|");
      await fixture.write("PostToolUse", "later", "clear|");
      await fixture.write("PreToolUse", "patch", "patch|", "same-turn", "private-patch", "apply_patch");
      expect(await fixture.terminalOutput()).toBe("blocked|clear|later|clear|patch|");
      expect(await fixture.ledgerContents()).not.toMatch(/private-command|private-patch/);
    });
  });

  it("keeps the blocked report when an unrelated working tool finishes", async () => {
    await withWriter(async fixture => {
      await fixture.write("PreToolUse", "first", "working:first|", "same-turn", "first-command");
      await fixture.write("PermissionRequest", "", "blocked:second|", "same-turn", "second-command");
      await fixture.write("PostToolUse", "first", "clear:first|", "same-turn", "first-command");
      expect(await fixture.terminalOutput()).toBe("working:first|blocked:second|");

      await fixture.write("PostToolUse", "second", "clear:second|", "same-turn", "second-command");
      await fixture.write("PreToolUse", "first", "stale:first|", "same-turn", "first-command");
      await fixture.write("PreToolUse", "third", "working:third|", "same-turn", "second-command");
      expect(await fixture.terminalOutput()).toBe("working:first|blocked:second|clear:second|working:third|");
    });
  });

  it("keeps the blocked report through an unrelated start until the approval's turn ends", async () => {
    await withWriter(async fixture => {
      await fixture.write("PermissionRequest", "", "blocked:second|", "same-turn", "second-command");
      await fixture.write("PreToolUse", "first", "working:first|", "same-turn", "first-command");
      await fixture.write("Stop", "", "done:other|", "other-turn");
      expect(await fixture.terminalOutput()).toBe("blocked:second|");

      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
      try {
        await fixture.write("PreToolUse", "first", "working:after-expiry|", "same-turn", "first-command");
        expect(await fixture.terminalOutput()).toBe("blocked:second|");

        await fixture.write("Stop", "", "done:pending|");
        await fixture.write("PreToolUse", "second", "stale:second|", "same-turn", "second-command");
        await fixture.write("PreToolUse", "first", "working:next|", "next-turn", "first-command");
        expect(await fixture.terminalOutput()).toBe("blocked:second|done:pending|working:next|");
      } finally {
        clock.mockRestore();
      }
    });
  });
});
