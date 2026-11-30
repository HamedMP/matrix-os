import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideCardChange, registerFactoryAutomationRules } from "../../../../packages/gateway/src/factory/coordinator/index.js";
import { TaskAutomationRules } from "../../../../packages/gateway/src/project-tasks/automation-rules.js";
import {
  CHECKS_PASSED, IMPLEMENT_DONE, REVIEW_CLEAN, SCOPE, createCoordinatorFixture, lastDispatch, type CoordinatorFixture,
} from "./helpers.js";

let fx: CoordinatorFixture;
afterEach(async () => { await fx.destroy(); });

const PR = { kind: "pr_opened" as const, prNumber: 41, prUrl: "https://github.com/HamedMP/matrix-os/pull/41", branch: "factory/run-a", headSha: "b".repeat(40) };

async function cardStatus(taskId: string) {
  return (await fx.tasks.getTask(SCOPE, taskId))?.status;
}

/** Start a run and take it to the ship gate (PR opened, clean review, passing checks). */
async function toShipGate(taskId: string) {
  await fx.card(taskId);
  await fx.coordinator.tick();
  const implement = lastDispatch(fx);
  await fx.emit(implement.stageRunId, { kind: "accepted" });
  await fx.emit(implement.stageRunId, PR);
  await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
  await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
  await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
  return (await fx.activeRun(taskId))!;
}

describe("card automation rules", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });

  it("assignment in todo starts a run and the first stage moves the card to In progress", async () => {
    await fx.card("task_start");
    expect(await cardStatus("task_start")).toBe("todo");
    await fx.coordinator.tick();
    expect(await fx.activeRun("task_start")).toMatchObject({ status: "running", current_stage: "implement" });
    expect(await cardStatus("task_start")).toBe("in_progress");
    const activity = await fx.tasks.listActivity(SCOPE, "task_start", 0, 50);
    expect(activity.rows.some((row) => row.actor === "factory:matrix-os" && row.kind === "moved")).toBe(true);
  });

  it("the ship gate moves the card to In review and asks whether to merge", async () => {
    const run = await toShipGate("task_gate");
    expect(run).toMatchObject({ status: "waiting_human", current_stage: "ship" });
    expect(await cardStatus("task_gate")).toBe("in_review");
    const thread = await fx.store.threadForRun(run.id);
    const messages = await fx.store.listMessages(thread!.id);
    expect(messages.map((message) => message.body)).toContain("Ready to merge? https://github.com/HamedMP/matrix-os/pull/41");
  });

  // Fault detected: moving a card back from In review was ignored, or reworked without the newest comments.
  it("a person moving the card back to In progress re-runs implement with the newest comments", async () => {
    const run = await toShipGate("task_back");
    await fx.comments.add(SCOPE, "task_back", "user:user_owner", "Please rename the toggle to SettingsToggle");
    await fx.move("task_back", "in_progress");
    await fx.coordinator.tick();
    const rework = lastDispatch(fx);
    expect(rework).toMatchObject({ stageKind: "implement", stageId: "implement", runId: run.id, branch: "factory/run-a", prNumber: 41 });
    expect(rework.prior).toMatchObject({
      kind: "rework", reason: "card_moved",
      messages: [expect.objectContaining({ body: "Please rename the toggle to SettingsToggle", channel: "board" })],
    });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "running", interventions: 1 });
  });

  it("a merge moves the card to Done and ends the run with its outcome", async () => {
    const run = await toShipGate("task_merge");
    fx.github.prs.set(41, { state: "merged", mergedAt: "2026-11-29T11:00:00.000Z", checks: "success" });
    fx.github.commitList.set(41, [{ authorLogin: "matrix-factory[bot]", committedAt: "2026-11-29T10:30:00.000Z" }]);
    await fx.coordinator.onPrEvent({ repo: "HamedMP/matrix-os", prNumber: 41, action: "merged" });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "done", outcome: "merged_clean", pr_state: "merged" });
    expect(await cardStatus("task_merge")).toBe("done");
    // Fault detected: factory moves looked like a person's moves on the board instead of registered automation.
    const { rows } = await fx.tasks.listActivity(SCOPE, "task_merge", 0, 50);
    expect(rows.filter((row) => row.kind === "moved").map((row) => [row.actor, row.summary])).toEqual([
      ["factory:matrix-os", "Automation · To do → In progress"],
      ["factory:matrix-os", "Automation · In progress → In review"],
      ["factory:matrix-os", "Automation · In review → Done"],
    ]);
  });

  // Fault detected: a factory move pulled back a card a person had already closed or cancelled.
  it("registers the factory's moves as board automation rules that never move a closed card", () => {
    const rules = registerFactoryAutomationRules(new TaskAutomationRules());
    expect(rules.list().map((rule) => [rule.id, rule.to])).toEqual([
      ["factory.start", "in_progress"], ["factory.ship_gate", "in_review"], ["factory.rework", "in_progress"], ["factory.merged", "done"],
    ]);
    for (const rule of rules.list()) {
      expect(rule.actorKinds).toEqual(["factory"]);
      expect(rule.from).not.toContain("done");
      expect(rule.from).not.toContain("canceled");
    }
  });

  // Fault detected: a cancelled card kept its agent running and spending.
  it("a cancelled card cancels the active stage and keeps the branch and PR", async () => {
    await fx.card("task_cancel");
    await fx.coordinator.tick();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, PR);
    await fx.move("task_cancel", "canceled");
    await fx.coordinator.tick();
    const run = (await fx.store.listRuns({ taskId: "task_cancel" })).rows[0]!;
    expect(run).toMatchObject({ status: "cancelled", outcome: "cancelled", branch: "factory/run-a", pr_number: 41 });
    expect(fx.relay.ofType("stage.cancel")).toEqual([expect.objectContaining({ stageRunId: implement.stageRunId, slot: "ada" })]);
  });

  it("archiving or unassigning the card cancels the run", async () => {
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
    await fx.card("task_archive");
    await fx.card("task_unassign");
    await fx.coordinator.tick();
    await fx.tasks.setArchived(SCOPE, "task_archive", true, "user:user_owner");
    const card = (await fx.tasks.getTask(SCOPE, "task_unassign"))!;
    await fx.tasks.updateTask(SCOPE, "task_unassign", Number(card.revision), { assignee: "user:user_owner" }, "user:user_owner");
    await fx.coordinator.tick();
    for (const taskId of ["task_archive", "task_unassign"]) {
      expect((await fx.store.listRuns({ taskId })).rows[0]).toMatchObject({ status: "cancelled", outcome: "cancelled" });
    }
  });

  // Fault detected: a card handed to an employee outside the factory kept the old run spending money.
  it("reassigning the card to an employee outside the factory cancels the run; to one inside keeps it", async () => {
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
    await fx.hire("emp_dee000001", "dee", []);
    await fx.card("task_away");
    await fx.card("task_stay");
    await fx.coordinator.tick();
    for (const [taskId, assignee] of [["task_away", "employee:emp_dee000001"], ["task_stay", "employee:emp_rex000001"]]) {
      const card = (await fx.tasks.getTask(SCOPE, taskId))!;
      await fx.tasks.updateTask(SCOPE, taskId, Number(card.revision), { assignee }, "user:user_owner");
    }
    await fx.coordinator.tick();
    expect((await fx.store.listRuns({ taskId: "task_away" })).rows[0]).toMatchObject({ status: "cancelled", outcome: "cancelled" });
    expect(await fx.activeRun("task_stay")).toMatchObject({ status: "running" });
  });

  // Fault detected: the employee list is capped, so a factory employee hired after 200 others read as an outsider.
  it("reassigning the card to a factory employee beyond the employee list cap keeps the run", async () => {
    for (let index = 0; index < 200; index += 1) await fx.hire(`emp_fill${String(index).padStart(4, "0")}`, `fill${index}`, []);
    await fx.hire("emp_zed000001", "zed", ["engineer"]);
    await fx.card("task_late");
    await fx.coordinator.tick();
    const card = (await fx.tasks.getTask(SCOPE, "task_late"))!;
    await fx.tasks.updateTask(SCOPE, "task_late", Number(card.revision), { assignee: "employee:emp_zed000001" }, "user:user_owner");
    await fx.coordinator.tick();
    expect(await fx.activeRun("task_late")).toMatchObject({ status: "running" });
  });

  // Fault detected: a person closing the card was recorded as a merge, or left the run running.
  it("a person moving the card to Done without a merge ends the run closed_by_person", async () => {
    await toShipGate("task_close");
    fx.github.prs.set(41, { state: "open", mergedAt: null, checks: "success" });
    await fx.move("task_close", "done");
    await fx.coordinator.tick();
    expect((await fx.store.listRuns({ taskId: "task_close" })).rows[0]).toMatchObject({ status: "done", outcome: "closed_by_person" });
  });

  it("a card marked Done by PR automation before the poll still records the merge", async () => {
    await toShipGate("task_raced");
    fx.github.prs.set(41, { state: "merged", mergedAt: "2026-11-29T11:00:00.000Z", checks: "success" });
    fx.github.commitList.set(41, [{ authorLogin: "nima", committedAt: "2026-11-29T10:40:00.000Z" }]);
    await fx.move("task_raced", "done");
    await fx.coordinator.tick();
    expect((await fx.store.listRuns({ taskId: "task_raced" })).rows[0]).toMatchObject({ status: "done", outcome: "merged_rework" });
  });
});

describe("decideCardChange", () => {
  const card = (patch: Record<string, unknown>) => ({
    id: "task_x", projectId: "p", key: null, title: "t", description: "", status: "in_progress", priority: "normal",
    assignee: "factory:matrix-os", revision: 1, archived: false, chatId: null, createdAt: new Date(), ...patch,
  }) as Parameters<typeof decideCardChange>[1];
  const run = { factory_id: "matrix-os", status: "running" };

  it("maps every card state to its rule", () => {
    expect(decideCardChange(run, null, false)).toEqual({ action: "cancel", reason: "card_removed" });
    expect(decideCardChange(run, card({ archived: true }), false)).toEqual({ action: "cancel", reason: "card_removed" });
    expect(decideCardChange(run, card({ status: "canceled" }), false)).toEqual({ action: "cancel", reason: "card_canceled" });
    expect(decideCardChange(run, card({ assignee: "factory:other" }), false)).toEqual({ action: "cancel", reason: "unassigned" });
    expect(decideCardChange(run, card({ assignee: null }), false)).toEqual({ action: "cancel", reason: "unassigned" });
    expect(decideCardChange(run, card({ status: "done" }), false)).toEqual({ action: "closed_by_person" });
    expect(decideCardChange(run, card({ status: "in_progress" }), true)).toEqual({ action: "rework" });
    expect(decideCardChange(run, card({ status: "in_progress" }), false)).toEqual({ action: "none" });
    expect(decideCardChange(run, card({ status: "in_review", assignee: "employee:emp_ada000001" }), true)).toEqual({ action: "none" });
  });
});
