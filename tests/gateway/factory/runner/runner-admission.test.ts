import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RelayThreadMessage } from "@matrix-os/contracts/factory";
import { createStageMessageQueue } from "../../../../packages/gateway/src/factory/runner/messages.js";
import { TerminalAgentVerbError } from "../../../../packages/gateway/src/terminal-agent/verbs.js";
import { agentCommit } from "./git-fixture.js";
import { createRunnerFixture, dispatchMessage, writeResult, type RunnerFixture } from "./runner-fixture.js";

describe("runner admission", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { await fx.destroy(); });

  // Fault detected: the busy check ran before the inbox write and the reservation after it, so two distinct
  // deliveries arriving together both started a stage on one employee.
  it("starts one stage when two different dispatches arrive together", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    const results = await Promise.all([
      fx.dispatch(dispatchMessage({ stageRunId: "stg_implement001" })),
      fx.dispatch(dispatchMessage({ stageRunId: "stg_implement002", runId: "run_abcdef654321" })),
    ]);
    await fx.runner.idle();
    expect(results.map((result) => result.status).sort()).toEqual([202, 409]);
    expect(fx.starts).toHaveLength(1);
  });

  // Fault detected: a cancel that arrived while the dispatch was still being recorded found no row, answered
  // `cancelled: false`, and the stage then started anyway; the coordinator never resends a cancel.
  it("cancels a stage whose cancel arrives while its dispatch is being recorded", async () => {
    const message = dispatchMessage();
    const transaction = fx.store.transaction.bind(fx.store);
    let slow = true; // the dispatch's inbox write is still pending when the cancel arrives
    fx.store.transaction = (async (work: Parameters<typeof transaction>[0]) => {
      if (slow) { slow = false; await new Promise((resolve) => setTimeout(resolve, 50)); }
      return transaction(work);
    }) as typeof fx.store.transaction;
    const [accepted, cancelled] = await Promise.all([
      fx.dispatch(message),
      fx.dispatch({ type: "stage.cancel", stageRunId: message.stageRunId, runId: message.runId, reason: "cancelled" }),
    ]);
    await fx.runner.idle();
    expect(accepted.status).toBe(202);
    expect(cancelled).toMatchObject({ status: 200, body: { cancelled: true } });
    expect(fx.starts).toHaveLength(0);
    expect(fx.events(message.stageRunId).at(-1)).toEqual({ kind: "failed", code: "cancelled", retryable: false });
  });
});

describe("stage message queue: unknown send outcome", () => {
  const long = (n: number): RelayThreadMessage => ({
    messageId: `msg_message${String(n).padStart(4, "0")}`, authorName: "Hamed", channel: "slack", member: true,
    body: `${"a".repeat(150)}${"b".repeat(150)}${"z".repeat(150)}`, at: "2026-11-29T10:00:00.000Z",
  });

  // Fault detected: one part of a long message with an unknown outcome dropped the whole message, so the parts after it
  // were never typed while the thread treated the message as delivered.
  it("types the parts after an uncertain part and never repeats the uncertain one", async () => {
    const attempts: string[] = [];
    const queue = createStageMessageQueue({
      terminal: { send: async (_ref, text) => { attempts.push(text); if (attempts.length === 2) throw new Error("socket closed"); } },
      ref: { workspaceId: "w_main", tabId: "t_1" }, maxChars: 200, log: () => undefined,
    });
    queue.enqueue([long(1)]);
    await queue.drain();
    await queue.drain();
    expect(new Set(attempts).size).toBe(attempts.length);
    expect(attempts.length).toBeGreaterThan(2);
    expect(attempts.join("").split("z").length - 1).toBe(150);
    expect(queue.pending()).toBe(0);
  });

  it("still retries a definitely refused part from that part", async () => {
    const attempts: string[] = [];
    const queue = createStageMessageQueue({
      terminal: { send: async (_ref, text) => { attempts.push(text); if (attempts.length === 2) throw new TerminalAgentVerbError("blocked"); } },
      ref: { workspaceId: "w_main", tabId: "t_1" }, maxChars: 200, log: () => undefined, setTimer: () => ({ cancel: () => undefined }),
    });
    queue.enqueue([long(1)]);
    await queue.drain();
    expect(queue.pending()).toBe(1);
    await queue.drain();
    expect(attempts[2]).toBe(attempts[1]);
    expect(queue.pending()).toBe(0);
  });
});
