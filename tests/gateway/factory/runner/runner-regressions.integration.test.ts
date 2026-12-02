import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentCommit } from "./git-fixture.js";
import { createRunnerFixture, dispatchMessage, waitFor, writeResult, type RunnerFixture } from "./runner-fixture.js";
import { createStageMessageQueue } from "../../../../packages/gateway/src/factory/runner/messages.js";
import { messageDeliveries } from "../../../../packages/gateway/src/factory/runner/stage-inputs.js";
import { createFactoryGit } from "../../../../packages/gateway/src/factory/runner/git.js";
import { FactoryRunnerStore } from "../../../../packages/gateway/src/factory/store/runner-store.js";

describe("runner dispatch faults", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { vi.restoreAllMocks(); await fx.destroy(); });

  it("starts a dispatch whose accepted event failed to queue when the coordinator retries it", async () => {
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    const original = FactoryRunnerStore.prototype.outboxAppend;
    let fail = true;
    vi.spyOn(FactoryRunnerStore.prototype, "outboxAppend").mockImplementation(async function (this: FactoryRunnerStore, input) {
      if (fail) { fail = false; throw new Error("database blip"); }
      return original.call(this, input);
    });
    const first = await fx.dispatch(dispatchMessage());
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(await fx.dispatch(dispatchMessage())).toEqual({ status: 202, body: { accepted: true, duplicate: false } });
    await fx.runner.idle();
    expect(fx.events("stg_implement001").map((event) => event.kind)).toEqual(["accepted", "started", "pr_opened", "finished"]);
  });

  it("does not open an approved PR when the stage was cancelled while its worktree was prepared", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const git = createFactoryGit({ homePath: fx.remote.home, remoteUrl: fx.remote.remoteUrl });
    const prepare = git.prepareWorktree.bind(git);
    git.prepareWorktree = async (input) => { await gate; return prepare(input); };
    await fx.restart({ git });
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1\n2\n3\n");
      await writeResult(stageDir, { summary: "Big change", type: "feat" });
      await done();
    });
    const pr = { title: "{type}({scope}): {summary}", limits: { maxAdditions: 2 } };
    release();
    await fx.dispatch(dispatchMessage({ options: { pr } }));
    await fx.runner.idle();
    let hold!: () => void;
    const held = new Promise<void>((resolve) => { hold = resolve; });
    let entered!: () => void;
    const inPrepare = new Promise<void>((resolve) => { entered = resolve; });
    git.prepareWorktree = async (input) => { entered(); await held; return prepare(input); };
    await fx.dispatch(dispatchMessage({
      stageRunId: "stg_implement002", branch: "factory/run_abcdef123456-add-the-settings-toggle",
      prior: { kind: "pr_limits_approved", prLimitsApproved: true, result: { summary: "Big change", type: "feat", testsRun: [] } }, options: { pr },
    }));
    await inPrepare;
    await fx.dispatch({ type: "stage.cancel", stageRunId: "stg_implement002", runId: "run_abcdef123456", reason: "cancelled" });
    hold();
    await fx.runner.idle();
    await waitFor(async () => fx.events("stg_implement002").length >= 2);
    expect(fx.github.calls.some((call) => call.method === "POST")).toBe(false);
    expect(fx.events("stg_implement002").map((event) => event.kind)).toEqual(["accepted", "failed"]);
  });
});

describe("long messages", () => {
  it("splits a message longer than one send into consecutive parts without dropping text", () => {
    const body = `${"a".repeat(9000)}END-INSTRUCTION`;
    const deliveries = messageDeliveries([{ messageId: "msg_message0001", authorName: "Hamed", channel: "slack", member: true, body, at: "2026-11-29T10:00:00.000Z" }], 4000);
    expect(deliveries.every((text) => text.length <= 4000)).toBe(true);
    expect(deliveries.join("")).toContain("END-INSTRUCTION");
    expect(deliveries.join("").length).toBe("[Message from Hamed via slack] ".length + body.length);
  });
  it("types every part of a long message, resuming after a refused part", async () => {
    const sent: string[] = [];
    let calls = 0;
    const queue = createStageMessageQueue({
      terminal: { send: async (_ref, text) => { calls += 1; if (calls === 2) { const { TerminalAgentVerbError } = await import("../../../../packages/gateway/src/terminal-agent/verbs.js"); throw new TerminalAgentVerbError("blocked"); } sent.push(text); } },
      ref: { workspaceId: "w_main", tabId: "t_1" }, maxChars: 4000, setTimer: () => ({ cancel() {} }),
    });
    queue.enqueue([{ messageId: "msg_message0001", authorName: "Hamed", channel: "slack", member: true, body: `${"a".repeat(9000)}END`, at: "2026-11-29T10:00:00.000Z" }]);
    await queue.drain();
    expect(queue.pending()).toBe(1);
    await queue.drain();
    expect(queue.pending()).toBe(0);
    expect(sent).toHaveLength(3);
    expect(sent.join("")).toBe(`[Message from Hamed via slack] ${"a".repeat(9000)}END`);
  });
});
