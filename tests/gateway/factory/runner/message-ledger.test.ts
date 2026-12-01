import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RelayThreadMessage } from "@matrix-os/contracts/factory";
import { createMessageLedger } from "../../../../packages/gateway/src/factory/runner/message-ledger.js";
import { createStageMessageQueue } from "../../../../packages/gateway/src/factory/runner/messages.js";
import { createRunnerFixture, dispatchMessage, waitFor, type RunnerFixture } from "./runner-fixture.js";

const STAGE = "stg_implement001";
const msg = (n: number): RelayThreadMessage => ({
  messageId: `msg_member${String(n).padStart(6, "0")}`, authorName: "Hamed", channel: "chat", member: true, body: `note ${n}`, at: "2026-11-29T10:00:00.000Z",
});

describe("message crash ledger", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { await fx.destroy(); });

  // Fault detected: a message the runner answered 202 for lived only in memory, so a hard crash (SIGKILL, power loss)
  // before it was typed lost it while the thread recorded it as delivered.
  it("records an accepted message on disk before the 202 and forgets it once typing starts", async () => {
    fx.setAgent(async () => { await new Promise(() => undefined); });
    const ledger = createMessageLedger(fx.remote.home);
    await fx.dispatch(dispatchMessage());
    // The tab is not open yet (the worktree is being prepared): the message is held for it.
    expect(await fx.dispatch({ type: "stage.message", stageRunId: STAGE, runId: "run_abcdef123456", messages: [msg(1)] })).toMatchObject({ status: 202 });
    expect(fx.starts).toHaveLength(0);
    expect(await ledger.read(STAGE)).toEqual([msg(1).messageId]);
    await waitFor(() => fx.sent.length === 1);
    await waitFor(async () => (await ledger.read(STAGE)).length === 0);
  });

  it("reports ledger ids as messages_untyped on the next start after a hard crash, before the stage ends", async () => {
    fx.setAgent(async () => { await new Promise(() => undefined); });
    await fx.dispatch(dispatchMessage());
    await waitFor(() => fx.events(STAGE).some((event) => event.kind === "started"));
    fx.liveTabs.clear();
    const runner = await fx.restart();
    // What a killed runner leaves behind: accepted ids it never started typing.
    await createMessageLedger(fx.remote.home).add(STAGE, [msg(2).messageId, msg(3).messageId]);
    expect(await runner.reconcileOnStart()).toEqual({ reattached: 0, failed: 1 });
    await runner.idle();
    const events = fx.events(STAGE);
    expect(events.slice(-2)).toEqual([
      { kind: "messages_untyped", messageIds: [msg(2).messageId, msg(3).messageId] },
      { kind: "failed", code: "runner_restarted", retryable: true },
    ]);
    expect(await readdir(join(fx.remote.home, "factory", "message-ledger"))).toEqual([]);
  });

  it("drops ledger files for stage runs this computer never recorded", async () => {
    await createMessageLedger(fx.remote.home).add("stg_unknown000001", [msg(4).messageId]);
    await fx.runner.reconcileOnStart();
    expect(await readdir(join(fx.remote.home, "factory", "message-ledger"))).toEqual([]);
    expect(fx.coordinatorEvents).toEqual([]);
  });
});

describe("message ledger file", () => {
  it("dedupes ids, refuses past its cap, and keeps concurrent writes", async () => {
    const fx = await createRunnerFixture();
    try {
      const ledger = createMessageLedger(fx.remote.home);
      const added = await Promise.all([ledger.add(STAGE, [msg(1).messageId, msg(1).messageId]), ledger.add(STAGE, [msg(1).messageId, msg(2).messageId])]);
      expect(added).toEqual([[msg(1).messageId], [msg(2).messageId]]);
      await expect(ledger.add(STAGE, Array.from({ length: 199 }, (_, index) => msg(index + 10).messageId))).rejects.toThrow("full");
      expect(await ledger.read(STAGE)).toEqual([msg(1).messageId, msg(2).messageId]);
      await expect(ledger.add("../escape", [msg(1).messageId])).rejects.toThrow();
    } finally {
      await fx.destroy();
    }
  });

  it("does not type a batch whose ledger update failed, and retries it later", async () => {
    const sent: string[] = []; let fail = true; let retry: (() => void) | null = null;
    const queue = createStageMessageQueue({
      terminal: { send: async (_ref, text) => { sent.push(text); } }, ref: { workspaceId: "w_main", tabId: "t_1" }, log: () => undefined,
      onTyping: async () => { if (fail) { fail = false; throw new Error("disk full"); } },
      setTimer: (run) => { retry = run; return { cancel: () => undefined }; },
    });
    queue.enqueue([msg(1)]);
    await queue.drain();
    expect(sent).toEqual([]);
    retry!();
    await queue.drain();
    expect(sent).toEqual(["[Message from Hamed via chat] note 1"]);
  });
});
