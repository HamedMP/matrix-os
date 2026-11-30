import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCoordinatorFixture, factoryYaml, type CoordinatorFixture } from "./helpers.js";

let fx: CoordinatorFixture;
afterEach(async () => { await fx.destroy(); });

describe("coordinator claims and reconcile", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });

  // Fault detected: two reconcile ticks (or a tick racing a board event) claimed the same card twice,
  // starting two runs and two implement stages on one card.
  it("starts exactly one run and one dispatch when two ticks race over a factory card", async () => {
    await fx.card("task_race1");
    await Promise.all([fx.coordinator.tick(), fx.coordinator.tick(), fx.coordinator.claimCard("task_race1", "board")]);
    const runs = await fx.store.listRuns({ taskId: "task_race1" });
    expect(runs.rows).toHaveLength(1);
    expect(fx.relay.dispatches()).toHaveLength(1);
    expect(fx.relay.dispatches()[0]).toMatchObject({ stageId: "implement", stageKind: "implement", runId: runs.rows[0]!.id });
    expect((await fx.store.getRun(runs.rows[0]!.id))?.current_stage_kind).toBe("implement");
  });

  // Fault detected: assigning a card to one employee was ignored and the engine picked another one.
  it("pins the employee a card is assigned to for the stages its role can run", async () => {
    await fx.card("task_pin1", { assignee: "employee:emp_lin000001" });
    await fx.coordinator.tick();
    const run = await fx.activeRun("task_pin1");
    expect(run?.pinned_employee_id).toBe("emp_lin000001");
    expect(fx.relay.dispatches()[0]).toMatchObject({ slot: "lin", employeeId: "emp_lin000001" });
  });

  // Fault detected: the employee list is capped, so a card assigned to a factory employee hired after 200 others was refused.
  it("claims a card assigned to a factory employee beyond the employee list cap", async () => {
    for (let index = 0; index < 200; index += 1) await fx.hire(`emp_fill${String(index).padStart(4, "0")}`, `fill${index}`, []);
    await fx.hire("emp_zed000001", "zed", ["engineer"]);
    await fx.card("task_late", { assignee: "employee:emp_zed000001" });
    const result = await fx.coordinator.claimCard("task_late", "board");
    expect(result).toMatchObject({ ok: true, run: { pinned_employee_id: "emp_zed000001" } });
  });

  // Fault detected: a card a person already started by hand was taken over by the factory.
  it("does not claim a card in progress that has no run, nor cards for other assignees", async () => {
    await fx.card("task_started", { status: "in_progress" });
    await fx.card("task_person", { assignee: "user:user_owner" });
    await fx.card("task_otherfactory", { assignee: "factory:another" });
    await fx.coordinator.tick();
    expect((await fx.store.listRuns({})).rows).toHaveLength(0);
    expect(fx.relay.sent).toHaveLength(0);
    expect(await fx.coordinator.claimCard("task_started", "board")).toEqual({ ok: false, code: "card_not_eligible" });
  });

  it("returns the existing run when a card that already runs is claimed again", async () => {
    await fx.card("task_again");
    const first = await fx.coordinator.claimCard("task_again", "linear");
    const second = await fx.coordinator.claimCard("task_again", "board");
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: "run_already_active" });
    expect(second.ok === false && "run" in second ? second.run.id : null).toBe(first.ok ? first.run.id : "missing");
  });
});

describe("coordinator capacity", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture({ yaml: (template) => factoryYaml(template, [["maxActiveRuns: 3", "maxActiveRuns: 1"]]) });
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
  });

  // Fault detected: the factory ignored `maxActiveRuns` and started every eligible card at once.
  it("respects maxActiveRuns and claims by priority, then age", async () => {
    await fx.card("task_old_normal");
    fx.clock.now = new Date(fx.clock.now.getTime() + 60_000);
    await fx.card("task_new_urgent", { priority: "urgent" });
    await fx.coordinator.tick();
    const runs = (await fx.store.listRuns({})).rows;
    expect(runs.map((run) => run.task_id)).toEqual(["task_new_urgent"]);
    expect(await fx.coordinator.claimCard("task_old_normal", "control_tower")).toEqual({ ok: false, code: "max_active_runs" });

    await fx.coordinator.applyCommand(runs[0]!.id, "stop", { actor: "user:user_owner", member: true });
    await fx.coordinator.tick();
    expect((await fx.activeRun("task_old_normal"))?.status).toBe("running");
  });

  // Fault detected: with no free employee, runs were claimed anyway and piled up.
  it("does not claim while no employee can take the first stage, then dispatches when one frees up", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [["maxActiveRuns: 3", "maxActiveRuns: 5"]]));
    await fx.card("task_cap1");
    await fx.card("task_cap2");
    await fx.card("task_cap3");
    await fx.coordinator.tick();
    expect((await fx.store.listRuns({ active: true })).rows).toHaveLength(2);
    expect(fx.relay.dispatches()).toHaveLength(2);
  });

  // Fault detected: Linear intake refused at max_active_runs left the card waiting forever on a Linear-only factory.
  it("starts a Linear-only factory's waiting card once a run ends", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [["maxActiveRuns: 3", "maxActiveRuns: 1"], ["  - kind: board", "  # board off"]]));
    await fx.card("task_lin1");
    await fx.card("task_lin2");
    const first = await fx.coordinator.claimCard("task_lin1", "linear");
    expect(await fx.coordinator.claimCard("task_lin2", "linear")).toEqual({ ok: false, code: "max_active_runs" });
    await fx.coordinator.applyCommand(first.ok ? first.run.id : "missing", "stop", { actor: "user:user_owner", member: true });
    await fx.coordinator.tick();
    expect(await fx.activeRun("task_lin2")).toMatchObject({ source: "linear", status: "running" });
  });

  // Fault detected: Slack intake refused at max_active_runs left the card waiting forever on a Slack-only factory.
  it("starts a Slack-only factory's waiting card once a run ends", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [
      ["maxActiveRuns: 3", "maxActiveRuns: 1"], ["  - kind: board", "  # board off"], ["  - kind: linear", "  # linear off"],
      ["  # - kind: slack\n  #   channel: C0123456789", "  - kind: slack\n    channel: C0123456789"],
    ]));
    await fx.card("task_slk1");
    await fx.card("task_slk2");
    const first = await fx.coordinator.claimCard("task_slk1", "slack");
    expect(await fx.coordinator.claimCard("task_slk2", "slack")).toEqual({ ok: false, code: "max_active_runs" });
    await fx.coordinator.applyCommand(first.ok ? first.run.id : "missing", "stop", { actor: "user:user_owner", member: true });
    await fx.coordinator.tick();
    expect(await fx.activeRun("task_slk2")).toMatchObject({ source: "slack", status: "running" });
  });
});
