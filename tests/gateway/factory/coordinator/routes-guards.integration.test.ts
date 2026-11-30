import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_API_BASE } from "@matrix-os/contracts/factory";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createPrincipalAccess } from "../../../../packages/gateway/src/factory/coordinator/index.js";
import { OWNER_ID, PROJECT_ID, createCoordinatorFixture, factoryYaml, type CoordinatorFixture } from "./helpers.js";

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

/** A runner's reply reporting the employee on `slot` ready. */
function statusReply(slot: string, employeeId: string) {
  return { status: 200, body: { type: "employee.status", employeeId, slot, status: "ready", activeStageRunId: null, harnesses: [], at: fx.clock.now.toISOString() } };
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
    fx.relay.reply = (slot, message) => (message.type === "employee.status.request" ? statusReply(slot, message.employeeId) : { status: 202 });
    const hire = { clientRequestId: "hire-ready01", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const response = await call("/employees", { body: hire });
    expect(response.status).toBe(201);
    const { employee } = await response.json() as { employee: { id: string; status: string } };
    expect(employee.status).toBe("ready");
    expect((await fx.store.getEmployee(employee.id))?.status).toBe("ready");
  });

  it("ignores a status reply for a different employee or slot", async () => {
    fx.relay.reply = (_slot, message) => (message.type === "employee.status.request" ? statusReply("ada", "emp_ada000001") : { status: 202 });
    const hire = { clientRequestId: "hire-wrong1", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const { employee } = await (await call("/employees", { body: hire })).json() as { employee: { status: string } };
    expect(employee.status).toBe("provisioning");
  });

  // Fault detected: a remote hire unreachable at hire stayed provisioning forever, and a slow probe stalled every run check.
  it("re-probes a still-provisioning employee in the background without delaying run reconciliation", async () => {
    fx.relay.reply = () => ({ status: 503 });
    const hire = { clientRequestId: "hire-later1", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const { employee } = await (await call("/employees", { body: hire })).json() as { employee: { id: string; status: string } };
    expect(employee.status).toBe("provisioning");
    let wake!: () => void;
    const reachable = new Promise<void>((resolve) => { wake = resolve; });
    fx.relay.reply = ((slot, message) => (message.type === "employee.status.request" ? reachable.then(() => statusReply(slot, message.employeeId)) : { status: 202 })) as typeof fx.relay.reply;
    expect((await startRun()).status).not.toBe("queued");
    wake();
    await vi.waitFor(async () => expect((await fx.store.getEmployee(employee.id))?.status).toBe("ready"));
  });

  // Fault detected: probes read the capped employee list, so a remote hire after 200 others stayed provisioning forever.
  it("probes every provisioning employee, page by page, beyond the employee list cap", async () => {
    const remote = { local: false, accessSource: "own_login", status: "provisioning", roles: [] } as const;
    for (let index = 0; index < 200; index += 1) await fx.store.createEmployee({ ...remote, id: `emp_fill${String(index).padStart(4, "0")}`, name: `F${index}`, runtimeSlot: `fill${index}` });
    await fx.store.createEmployee({ ...remote, id: "emp_zed000001", name: "Zed", runtimeSlot: "zed" });
    fx.relay.reply = (slot, message) => (message.type === "employee.status.request" ? statusReply(slot, message.employeeId) : { status: 202 });
    await fx.coordinator.tick();
    await vi.waitFor(async () => expect((await fx.store.getEmployee("emp_zed000001"))?.status).toBe("ready"), { timeout: 5_000 });
  });

  // Fault detected: an authenticated caller with no project access watched employee updates on the live stream.
  it("refuses the live event stream to a caller with no project access", async () => {
    const stranger = await call("/events", { user: "user_stranger" });
    expect(stranger.status).toBe(403);
    expect(await stranger.json()).toEqual({ error: { code: "forbidden" } });
    expect(fx.coordinator.events.size()).toBe(0);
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

  // Fault detected: a restore replaced a version saved after the owner opened the restore dialog.
  it("refuses a restore whose base version is no longer the latest", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [["requireCi: false", "requireCi: true"]]));
    const stale = await call("/factories/matrix-os/restore", { body: { version: 1, baseVersion: 1 } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: { code: "revision_conflict" } });
    const current = await call("/factories/matrix-os/restore", { body: { version: 1, baseVersion: 2 } });
    expect(await current.json()).toMatchObject({ version: 3 });
  });

  // Fault detected: an answer that failed after its message was stored was skipped forever as a duplicate.
  it("retries a message's answer after a failure instead of treating the retry as done", async () => {
    const run = await startRun();
    const question = await fx.store.createQuestion({ id: "q_retry00001", runId: run.id, kind: "approve", prompt: "Ship it?" });
    const post = () => call(`/runs/${run.id}/messages`, {
      user: "user_member", body: { clientMessageId: "cm-retry0001", body: "approved", questionId: question.id },
    });
    vi.spyOn(FactoryRepository.prototype, "answerQuestion").mockRejectedValueOnce(new Error("connection reset"));
    expect((await post()).status).toBe(500);
    expect(await fx.store.getQuestion(question.id)).toMatchObject({ status: "open" });
    const retried = await post();
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ duplicate: true });
    expect(await fx.store.getQuestion(question.id)).toMatchObject({ status: "answered", answer: "approved" });
    // Once applied, a further retry is a plain duplicate.
    expect(await (await post()).json()).toMatchObject({ duplicate: true });
  });

  // Fault detected: a member removed from a project kept receiving its live events on an open stream.
  it("closes a live event stream when the caller's project access changes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let projects: string[] = [PROJECT_ID];
      const coordinator = fx.restart({
        access: createPrincipalAccess({
          ownerId: OWNER_ID, principal: (c) => ({ userId: c.req.header("x-test-user")! }), memberProjects: async () => projects,
        }),
      });
      const response = await coordinator.routes().request(`${FACTORY_API_BASE}/events`, { headers: { "x-test-user": "user_member" } });
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ping");
      projects = [];
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await reader.read()).done).toBe(true);
      expect(coordinator.events.size()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
