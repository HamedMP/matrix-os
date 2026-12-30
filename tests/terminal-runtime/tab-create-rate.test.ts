// Detects (Greptile on #4087): the runtime's herdr tab rate limit answered as
// `capacity`, so a client was told the computer is full and got no retry delay.
// The refusal is its own error, says when to retry, stages nothing, and keeps
// both through the runtime socket's error encoding.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TerminalRateLimitedError, TerminalRuntimeError, terminalRuntimeErrorDetails, terminalRuntimeErrorFromDetails,
} from "../../packages/terminal-runtime/src/errors.js";
import { TerminalRuntime, type ZellijAttachment, type ZellijObserver, type ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });

class CountingEngine implements ZellijRuntimeAdapter {
  created = 0;
  async ensureSession(): Promise<void> { /* implicit */ }
  async createTab() {
    this.created += 1;
    return { tabId: this.created, paneId: `terminal_${this.created}` };
  }
  async openAttachment(): Promise<ZellijAttachment> {
    return { write: async () => undefined, resize: async () => undefined, close: async () => undefined };
  }
  async subscribeWorkspace(): Promise<ZellijObserver> { return { close: async () => undefined }; }
  async listHeldPaneExits() { return []; }
}

describe("herdr tab creation rate limit", () => {
  it("refuses with a rate-limit error that says when to retry and starts nothing", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-tab-rate-"));
    homes.push(homePath);
    let clock = Date.parse("2026-12-08T01:00:00.000Z");
    const engine = new CountingEngine();
    const runtime = new TerminalRuntime({
      store: new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr", now: () => new Date(clock) }),
      zellij: engine,
      herdrTabCreateRate: { maxAttempts: 2, windowMs: 60_000 },
    });
    try {
      const workspace = await runtime.ensureWorkspace({});
      await runtime.createTab(workspace.id, { name: "a", cwd: "" });
      clock += 20_000;
      await runtime.createTab(workspace.id, { name: "b", cwd: "" });
      clock += 500;
      const refused = await runtime.createTab(workspace.id, { name: "c", cwd: "" }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(TerminalRateLimitedError);
      // The oldest attempt leaves the window 39.5 s from now.
      expect(refused).toMatchObject({ retryAfterSeconds: 40 });
      expect(engine.created).toBe(2);
      expect((await runtime.listWorkspaces())[0]!.tabs.map((tab) => tab.name)).toEqual(["a", "b"]);
      clock += 40_000;
      await expect(runtime.createTab(workspace.id, { name: "c", cwd: "" })).resolves.toMatchObject({ name: "c" });
    } finally {
      await runtime.shutdown();
    }
  });

  it("survives the runtime socket's error encoding, apart from capacity", () => {
    const sent = terminalRuntimeErrorDetails(new TerminalRateLimitedError(12_300));
    expect(sent.code).toBe("conflict");
    const received = terminalRuntimeErrorFromDetails(sent);
    expect(received).toBeInstanceOf(TerminalRateLimitedError);
    expect(received).toMatchObject({ retryAfterSeconds: 13 });

    const capacity = terminalRuntimeErrorFromDetails(terminalRuntimeErrorDetails(new TerminalRuntimeError("capacity")));
    expect(capacity).not.toBeInstanceOf(TerminalRateLimitedError);
    expect(capacity.code).toBe("capacity");
  });
});
