import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_API_BASE } from "@matrix-os/contracts/factory";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { OWNER_ID, createCoordinatorFixture, type CoordinatorFixture } from "./helpers.js";

const OTHER_PROJECT = "proj_other";

let fx: CoordinatorFixture;
beforeEach(async () => {
  fx = await createCoordinatorFixture();
  await fx.hire("emp_ada000001", "ada", ["engineer"]);
  await fx.hire("emp_rex000001", "rex", ["reviewer"]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fx.destroy();
});

function call(path: string, init: { user?: string; body?: unknown } = {}) {
  return fx.coordinator.routes().request(`${FACTORY_API_BASE}${path}`, {
    method: init.body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-test-user": init.user ?? "user_owner" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

async function startRun() {
  await fx.card("task_route");
  await fx.coordinator.tick();
  return (await fx.activeRun("task_route"))!;
}

/** A run with an open question in a project user_member cannot see. */
async function otherProjectQuestion() {
  const scope = { ownerId: OWNER_ID, projectId: OTHER_PROJECT };
  await fx.tasks.ensureBoard(scope, "OTH");
  await fx.tasks.createTask(scope, {
    id: "task_other", title: "Other card", description: "Elsewhere", status: "todo", priority: "normal",
    assignee: "factory:matrix-os" as never, clientRequestId: "req_task_other", payloadHash: "b".repeat(64),
  }, "user:user_owner");
  const card = await fx.tasks.getTask(scope, "task_other");
  const run = await fx.store.claimRun({
    ownerId: OWNER_ID, taskId: "task_other", cardRevision: Number(card!.revision), runId: "run_other0001", projectId: OTHER_PROJECT,
    taskKey: null, title: "Other card", factoryId: "matrix-os", factoryVersion: 1, source: "board",
  });
  return fx.store.createQuestion({ id: "q_other0001", runId: run.id, kind: "approve", prompt: "Ship it?" });
}

describe("factory route guards", () => {
  // Fault detected: a member answered another project's question through a thread they can post in.
  it("refuses a message answer for a question outside the thread's run", async () => {
    const run = await startRun();
    const question = await otherProjectQuestion();
    const response = await call(`/runs/${run.id}/messages`, {
      user: "user_member", body: { clientMessageId: "cm-cross00001", body: "approved", questionId: question.id },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found" } });
    expect(await fx.store.getQuestion(question.id)).toMatchObject({ status: "open", answer: null });
  });

  // Fault detected: an authenticated caller with no project access read the employee list.
  it("lists employees only to the owner and project members", async () => {
    const stranger = await call("/employees", { user: "user_stranger" });
    expect(stranger.status).toBe(403);
    expect(await stranger.json()).toEqual({ error: { code: "forbidden" } });
    expect((await call("/employees", { user: "user_member" })).status).toBe(200);
    expect((await call("/employees")).status).toBe(200);
  });

  // Fault detected: the hire route dropped the runner's status reply, so remote hires stayed provisioning.
  it("applies the runner's status reply to a new remote hire", async () => {
    fx.relay.reply = (slot, message) => (message.type === "employee.status.request" ? {
      status: 200,
      body: {
        type: "employee.status", employeeId: message.employeeId, slot, status: "ready", activeStageRunId: null, harnesses: [],
        at: fx.clock.now.toISOString(),
      },
    } : { status: 202 });
    const hire = { clientRequestId: "hire-ready01", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const response = await call("/employees", { body: hire });
    expect(response.status).toBe(201);
    const { employee } = await response.json() as { employee: { id: string; status: string } };
    expect(employee.status).toBe("ready");
    expect((await fx.store.getEmployee(employee.id))?.status).toBe("ready");
  });

  it("ignores a status reply for a different employee or slot", async () => {
    fx.relay.reply = (_slot, message) => (message.type === "employee.status.request" ? {
      status: 200,
      body: {
        type: "employee.status", employeeId: "emp_ada000001", slot: "ada", status: "ready", activeStageRunId: null, harnesses: [],
        at: fx.clock.now.toISOString(),
      },
    } : { status: 202 });
    const hire = { clientRequestId: "hire-wrong1", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const { employee } = await (await call("/employees", { body: hire })).json() as { employee: { status: string } };
    expect(employee.status).toBe("provisioning");
  });

  // Fault detected: a hire committed the employee without its direct thread, and retries never created it.
  it("creates the employee and its direct thread together, and a retry completes the hire", async () => {
    const hire = { clientRequestId: "hire-atomic1", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const spy = vi.spyOn(FactoryRepository.prototype, "createThread").mockRejectedValueOnce(new Error("disk full"));
    const failed = await call("/employees", { body: hire });
    expect(failed.status).toBe(500);
    expect(await fx.store.findEmployeeBySlot("lin")).toBeUndefined();
    spy.mockRestore();
    const retried = await call("/employees", { body: hire });
    expect(retried.status).toBe(201);
    const { employee } = await retried.json() as { employee: { id: string } };
    expect(await fx.store.threadForEmployee(employee.id)).toBeDefined();
  });

  // Fault detected: a retried command with the same request id acted again or failed instead of replaying.
  it("replays a command's original result for a retried client request id", async () => {
    const run = await startRun();
    const pause = () => call(`/runs/${run.id}/commands`, { user: "user_member", body: { clientRequestId: "cr-replay001", command: "pause" } });
    const first = await pause();
    expect(first.status).toBe(200);
    const original = await first.json() as { run: { status: string }; reply: string };
    expect(original).toMatchObject({ run: { status: "paused" }, reply: expect.stringContaining("Paused") });
    const lostResponseRetry = await pause();
    expect(lostResponseRetry.status).toBe(200);
    expect(await lostResponseRetry.json()).toEqual(original);
    const resume = await call(`/runs/${run.id}/commands`, { user: "user_member", body: { clientRequestId: "cr-replay002", command: "resume" } });
    expect(await resume.json()).toMatchObject({ run: { status: "running" } });
    const lateRetry = await pause();
    expect(await lateRetry.json()).toEqual(original);
    expect((await fx.store.getRun(run.id))?.status).toBe("running");
    // Another caller's identical request id is its own request.
    const owner = await call(`/runs/${run.id}/commands`, { body: { clientRequestId: "cr-replay001", command: "pause" } });
    expect(await owner.json()).toMatchObject({ run: { status: "paused" } });
  });
});
