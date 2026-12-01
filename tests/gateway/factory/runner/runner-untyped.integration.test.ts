import { afterEach, describe, expect, it } from "vitest";
import { FactoryError } from "@matrix-os/contracts/factory";
import { agentCommit } from "./git-fixture.js";
import { createRunnerFixture, dispatchMessage, waitFor, writeResult, type RunnerFixture } from "./runner-fixture.js";
import { createStageMessageQueue } from "../../../../packages/gateway/src/factory/runner/messages.js";

const note = (id: string) => ({ messageId: id, authorName: "Hamed", channel: "chat" as const, member: true, body: "Also update the docs", at: "2026-11-29T10:00:00.000Z" });
const deliver = (fx: RunnerFixture, stageRunId: string, ids: string[]) => fx.dispatch({ type: "stage.message", stageRunId, runId: "run_abcdef123456", messages: ids.map(note) });

describe("factory runner: messages a stage never typed", () => {
  let fx: RunnerFixture;
  afterEach(async () => { await fx.destroy(); });

  it("reports messages held while preparing as untyped when preparation fails", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fx = await createRunnerFixture({ tokens: { get: async () => { await gate; throw new FactoryError("github_unavailable", 503); }, clear: () => undefined } });
    await fx.dispatch(dispatchMessage());
    expect(await deliver(fx, "stg_implement001", ["msg_member000001", "msg_member000002"])).toMatchObject({ status: 202 });
    release();
    await fx.runner.idle();
    const events = fx.events("stg_implement001");
    expect(events.map((event) => event.kind)).toEqual(["accepted", "messages_untyped", "failed"]);
    expect(events[1]).toEqual({ kind: "messages_untyped", messageIds: ["msg_member000001", "msg_member000002"] });
    // The stage run has ended: later deliveries are refused, so the sender keeps them pending.
    expect((await deliver(fx, "stg_implement001", ["msg_member000003"])).status).toBe(409);
  });

  it("reports a message that arrives after the tab closed but before the stage ends", async () => {
    fx = await createRunnerFixture();
    fx.setAgent(async ({ cwd, stageDir, done }) => {
      await agentCommit(cwd, "a.txt", "1");
      await writeResult(stageDir, { summary: "x", type: "fix" });
      await done();
    });
    await fx.dispatch(dispatchMessage());
    await waitFor(() => fx.liveTabs.size === 0 && fx.starts.length === 1);
    // The tab is gone; the implement stage is still pushing or opening its PR.
    const status = (await deliver(fx, "stg_implement001", ["msg_member000009"])).status;
    await fx.runner.idle();
    const events = fx.events("stg_implement001");
    if (status === 202) expect(events).toContainEqual({ kind: "messages_untyped", messageIds: ["msg_member000009"] });
    else expect(status).toBe(409);
    expect(fx.sent).toEqual([]);
  });

  it("refuses messages for a checks stage instead of holding them forever", async () => {
    fx = await createRunnerFixture();
    await fx.dispatch(dispatchMessage({ stageRunId: "stg_checks00001", stageKind: "checks", options: { command: "sleep 1" } }));
    await waitFor(() => fx.events("stg_checks00001").some((event) => event.kind === "started"));
    expect((await deliver(fx, "stg_checks00001", ["msg_member000004"])).status).toBe(409);
    await fx.runner.idle();
  });
});

describe("stage message queue limits", () => {
  it("refuses a delivery that does not fit instead of dropping an accepted message", () => {
    const queue = createStageMessageQueue({ terminal: { send: async () => { await new Promise(() => undefined); } }, ref: { workspaceId: "w", tabId: "t" }, log: () => undefined });
    expect(queue.enqueue(Array.from({ length: 100 }, (_, index) => note(`msg_member${String(index).padStart(6, "0")}`)))).toBe(100);
    expect(queue.enqueue([note("msg_member999999")])).toBe("full");
    expect(queue.close()).toHaveLength(100);
    expect(queue.enqueue([note("msg_member999998")])).toBe("closed");
  });
});
