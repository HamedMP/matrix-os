import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FACTORY_API_BASE, FactoryStatusResponseSchema, ListRunsResponseSchema, MetricsResponseSchema, RunDetailResponseSchema,
} from "@matrix-os/contracts/factory";
import { IMPLEMENT_DONE, createCoordinatorFixture, factoryYaml, lastDispatch, type CoordinatorFixture } from "./helpers.js";

let fx: CoordinatorFixture;
beforeEach(async () => {
  fx = await createCoordinatorFixture();
  await fx.hire("emp_ada000001", "ada", ["engineer"]);
  await fx.hire("emp_rex000001", "rex", ["reviewer"]);
});
afterEach(async () => { await fx.destroy(); });

function call(path: string, init: { method?: string; user?: string | null; body?: unknown; raw?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const user = init.user === undefined ? "user_owner" : init.user;
  if (user) headers["x-test-user"] = user;
  return fx.coordinator.routes().request(`${FACTORY_API_BASE}${path}`, {
    method: init.method ?? (init.body !== undefined || init.raw !== undefined ? "POST" : "GET"), headers,
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

async function startRun() {
  await fx.card("task_route");
  await fx.coordinator.tick();
  return (await fx.activeRun("task_route"))!;
}

describe("factory routes", () => {
  // Fault detected: a member with no access created employee thread rows, and members read every employee's direct thread.
  it("keeps employee direct threads owner-only and creates nothing for other callers", async () => {
    const before = await fx.store.threadForEmployee("emp_ada000001");
    expect(before).toBeUndefined();
    for (const user of ["user_member", "user_stranger"]) {
      const response = await call("/employees/emp_ada000001/messages", { user, body: { body: "hello", clientMessageId: "req_direct00001" } });
      expect(response.status).toBe(404);
    }
    expect(await fx.store.threadForEmployee("emp_ada000001")).toBeUndefined();
    const owner = await call("/employees/emp_ada000001/messages", { body: { body: "hello", clientMessageId: "req_direct00002" } });
    expect(owner.status).toBeLessThan(300);
    const thread = (await fx.store.threadForEmployee("emp_ada000001"))!;
    expect((await call(`/threads/${thread.id}/messages`, { user: "user_member" })).status).toBe(404);
    expect((await call(`/threads/${thread.id}/messages`)).status).toBe(200);
  });

  // Fault detected: Control Tower's employee history GET had no route, and a read created thread rows.
  it("lets only the owner read an employee's direct thread, without creating it", async () => {
    expect(await (await call("/employees/emp_ada000001/messages")).json()).toEqual({ messages: [], nextAfterSeq: null });
    expect(await fx.store.threadForEmployee("emp_ada000001")).toBeUndefined();
    expect((await call("/employees/emp_ada000001/messages", { user: "user_member" })).status).toBe(404);
    await call("/employees/emp_ada000001/messages", { body: { body: "hello", clientMessageId: "req_direct00003" } });
    expect(await (await call("/employees/emp_ada000001/messages")).json()).toMatchObject({ messages: [expect.objectContaining({ body: "hello" })] });
  });

  it("answers 401 without a principal and 404 on a computer that is not the primary", async () => {
    expect((await call("/runs", { user: null })).status).toBe(401);
    const employeeComputer = fx.restart({ isPrimary: false });
    const response = await employeeComputer.routes().request(`${FACTORY_API_BASE}/runs`, { headers: { "x-test-user": "user_owner" } });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_primary_computer" } });
  });

  // Fault detected: a project member could edit factory files or hire.
  it("keeps factory files and hiring owner-only", async () => {
    const save = { content: factoryYaml(fx.template, [["maxRounds: 3", "maxRounds: 2"]]), message: "Two rounds", baseVersion: 1 };
    const member = await call("/factories/matrix-os", { method: "PUT", user: "user_member", body: save });
    expect(member.status).toBe(403);
    expect(await member.json()).toEqual({ error: { code: "owner_only" } });
    const owner = await call("/factories/matrix-os", { method: "PUT", body: save });
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({ version: 2 });
    const invalid = await call("/factories/matrix-os", { method: "PUT", body: { ...save, content: "schema: nope", baseVersion: 2 } });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: { code: "invalid_factory_file" } });
    expect((await call("/factories/matrix-os/versions")).status).toBe(200);
    expect(await (await call("/factories/matrix-os/diff?a=1&b=2")).json()).toMatchObject({ a: 1, b: 2 });
    const hire = { clientRequestId: "hire-0001", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    expect((await call("/employees", { user: "user_member", body: hire })).status).toBe(403);
  });

  it("registers a hire once per client request and refuses local employees outside local test mode", async () => {
    const hire = { clientRequestId: "hire-0002", name: "Lin", runtimeSlot: "lin", accessSource: "own_login", roles: [{ roleId: "engineer" }] };
    const first = await call("/employees", { body: hire });
    expect(first.status).toBe(201);
    const { employee } = await first.json() as { employee: { id: string; status: string; roles: unknown[] } };
    expect(employee).toMatchObject({ status: "provisioning", roles: [{ roleId: "engineer", roleVersion: 1 }] });
    const again = await call("/employees", { body: hire });
    expect((await again.json() as { employee: { id: string } }).employee.id).toBe(employee.id);
    // The runner never replied, so the retry asks for the still-provisioning employee's status again.
    const request = expect.objectContaining({ slot: "lin", employeeId: employee.id });
    expect(fx.relay.ofType("employee.status.request")).toEqual([request, request]);
    expect(await fx.store.listEmployees()).toHaveLength(3);
    const local = await call("/employees", { body: { ...hire, clientRequestId: "hire-0003", runtimeSlot: undefined, local: true } });
    expect(local.status).toBe(403);
    expect(await local.json()).toEqual({ error: { code: "local_mode_refused" } });
    const localMode = fx.restart({ localMode: true });
    const allowed = await localMode.routes().request(`${FACTORY_API_BASE}/employees`, {
      method: "POST", headers: { "x-test-user": "user_owner", "content-type": "application/json" },
      body: JSON.stringify({ ...hire, clientRequestId: "hire-0004", runtimeSlot: undefined, local: true }),
    });
    expect(allowed.status).toBe(201);
    expect(await allowed.json()).toMatchObject({ employee: { local: true, status: "ready" } });
  });

  // Fault detected: someone without project access read runs and threads of that project.
  it("shows runs only to people with access to the run's project", async () => {
    const run = await startRun();
    const owner = RunDetailResponseSchema.parse(await (await call(`/runs/${run.id}`)).json());
    expect(owner.run).toMatchObject({ id: run.id, status: "running" });
    expect(owner.stages).toHaveLength(1);
    expect((await call(`/runs/${run.id}`, { user: "user_member" })).status).toBe(200);
    expect((await call(`/runs/${run.id}`, { user: "user_stranger" })).status).toBe(404);
    expect(ListRunsResponseSchema.parse(await (await call("/runs", { user: "user_stranger" })).json()).runs).toEqual([]);
    expect(ListRunsResponseSchema.parse(await (await call("/runs?active=true", { user: "user_member" })).json()).runs).toHaveLength(1);
  });

  it("applies a member's slash command posted as a message, stored once per client message id", async () => {
    const run = await startRun();
    const post = () => call(`/runs/${run.id}/messages`, { user: "user_member", body: { clientMessageId: "cm-00000001", body: "/stop" } });
    const first = await post();
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ duplicate: false, message: { command: "stop", member: true, channel: "control_tower" } });
    expect(await (await post()).json()).toMatchObject({ duplicate: true });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "cancelled", outcome: "cancelled", interventions: 1 });
    const messages = await (await call(`/runs/${run.id}/messages`)).json() as { messages: Array<{ body: string }> };
    expect(messages.messages.map((message) => message.body)).toContain("/stop");
  });

  it("runs commands through the command route and replies to /status", async () => {
    const run = await startRun();
    const status = await call(`/runs/${run.id}/commands`, { user: "user_member", body: { clientRequestId: "cr-00000001", command: "status" } });
    expect(await status.json()).toMatchObject({ reply: expect.stringContaining("running") });
    const pause = await call(`/runs/${run.id}/commands`, { body: { clientRequestId: "cr-00000002", command: "pause" } });
    expect(await pause.json()).toMatchObject({ run: { status: "paused" } });
    const resume = await call(`/runs/${run.id}/commands`, { body: { clientRequestId: "cr-00000003", command: "resume" } });
    expect(await resume.json()).toMatchObject({ run: { status: "running" } });
    expect(fx.relay.dispatches()).toHaveLength(2);
    const stranger = await call(`/runs/${run.id}/commands`, { user: "user_stranger", body: { clientRequestId: "cr-00000004", command: "stop" } });
    expect(stranger.status).toBe(404);
  });

  it("first answer wins on a question", async () => {
    const run = await startRun();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: null });
    await fx.emit(implement.stageRunId, { kind: "ask", questionKind: "approve", prompt: "Open a PR over the size limit?", options: ["yes", "no"] });
    const [question] = await fx.store.listQuestions(run.id);
    const answer = (user: string, text: string) => call(`/questions/${question!.id}/answer`, { user, body: { clientRequestId: `qa-${user}`, answer: text } });
    expect((await answer("user_member", "yes")).status).toBe(200);
    const second = await answer("user_owner", "no");
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: { code: "already_answered" } });
    expect(fx.relay.ofType("stage.message")).toEqual([expect.objectContaining({ stageRunId: implement.stageRunId })]);
    expect((await fx.store.getStageRun(implement.stageRunId))?.status).toBe("running");
  });

  // Fault detected: /pause left the cancelled stage's question open until it expired.
  it("cancels the stage's open question when the run is paused", async () => {
    const run = await startRun();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: null });
    await fx.emit(implement.stageRunId, { kind: "ask", questionKind: "answer", prompt: "Which API?", options: ["v1", "v2"] });
    await call(`/runs/${run.id}/commands`, { body: { clientRequestId: "cr-00000009", command: "pause" } });
    expect((await fx.store.listQuestions(run.id)).map((question) => question.status)).toEqual(["cancelled"]);
  });

  it("enforces the body limit on mutations, DELETE-free routes included", async () => {
    const run = await startRun();
    const big = JSON.stringify({ clientMessageId: "cm-00000009", body: "x".repeat(20 * 1024) });
    const response = await call(`/runs/${run.id}/messages`, { raw: big });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: "payload_too_large" } });
    expect((await call(`/runs/${run.id}/messages`, { raw: "{not json" })).status).toBe(400);
  });

  it("reports metrics with cost per merged PR grouped by basis, never summed", async () => {
    const run = await startRun();
    await fx.emit(lastDispatch(fx).stageRunId, {
      kind: "usage", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2.4, costBasis: "api_equivalent",
    });
    await fx.emit(lastDispatch(fx).stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    const current = (await fx.store.getRun(run.id))!;
    await fx.store.updateRun(run.id, Number(current.revision), { status: "done", outcome: "merged_clean", finishedAt: fx.clock.now, mergedAt: fx.clock.now });
    const metrics = MetricsResponseSchema.parse(await (await call("/metrics?windowDays=7")).json()).metrics;
    expect(metrics).toMatchObject({ runs: 1, mergedClean: 1, mergedCleanRate: 1, costPerMergedPr: [{ basis: "api_equivalent", costUsd: 2.4, mergedPrs: 1 }] });
    expect(MetricsResponseSchema.parse(await (await call("/metrics", { user: "user_stranger" })).json()).metrics.runs).toBe(0);
  });

  it("creates a Control Tower task on the factory's board and starts its run", async () => {
    const response = await call("/tasks", { user: "user_member", body: { clientRequestId: "ct-00000001", factoryId: "matrix-os", title: "Speed up login" } });
    expect(response.status).toBe(201);
    const { taskId } = await response.json() as { taskId: string };
    expect(await fx.activeRun(taskId)).toMatchObject({ source: "control_tower", status: "running" });
    expect((await call("/tasks", { user: "user_stranger", body: { clientRequestId: "ct-00000002", factoryId: "matrix-os", title: "x" } })).status).toBe(404);
  });

  // Fault detected: a stale editor moved a pin or retired an employee that changed meanwhile.
  it("moves pins and retires employees guarded by the employee revision", async () => {
    const roleV2 = (await fx.registry.getRole("reviewer"))!.content.replace("maxTurns: 3", "maxTurns: 2");
    expect((await fx.registry.saveRole("reviewer", roleV2, { message: "Insist on tests", author: "user:user_owner" })).ok).toBe(true);
    const pin = await call("/employees/emp_rex000001/pins", { body: { roleId: "reviewer", roleVersion: 2, baseRevision: 1 } });
    expect(await pin.json()).toMatchObject({ employee: { roles: [{ roleId: "reviewer", roleVersion: 2 }], revision: 2 } });
    const stale = await call("/employees/emp_rex000001/pins", { body: { roleId: "reviewer", roleVersion: 1, baseRevision: 1 } });
    expect(stale.status).toBe(409);
    expect((await call("/employees/emp_rex000001/pins", { body: { roleId: "reviewer", roleVersion: 9, baseRevision: 2 } })).status).toBe(404);
    const retire = await call("/employees/emp_rex000001/retire", { body: { baseRevision: 2 } });
    expect(await retire.json()).toMatchObject({ employee: { status: "retired" } });
    const employees = await (await call("/employees", { user: "user_member" })).json() as { employees: Array<{ id: string }> };
    expect(employees.employees.map((employee) => employee.id)).toEqual(["emp_ada000001"]);
  });

  it("streams live events to a subscriber with access", async () => {
    const abort = new AbortController();
    const response = await fx.coordinator.routes().request(`${FACTORY_API_BASE}/events`, { headers: { "x-test-user": "user_member" }, signal: abort.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = decoder.decode((await reader.read()).value);
    await startRun();
    for (let i = 0; i < 5 && !text.includes("run.updated"); i += 1) text += decoder.decode((await reader.read()).value);
    expect(text).toContain("event: run.updated");
    abort.abort();
    await reader.cancel();
  });

  // Fault detected: the dev token setup leaked the token back, reached members, or worked outside local test mode.
  it("saves a development GitHub token for the owner in local test mode only and never returns it", async () => {
    const token = `github_pat_${"A".repeat(22)}_${"b".repeat(59)}`;
    const saved: string[] = [];
    let present = false;
    const devGithubToken = {
      present: () => present,
      async save(value: string) { saved.push(value); present = true; },
    };
    const outside = await call("/setup/dev-github-token", { body: { token } });
    expect(outside.status).toBe(403);
    expect(await outside.json()).toEqual({ error: { code: "local_mode_refused" } });
    expect(FactoryStatusResponseSchema.parse(await (await call("/status")).json()).localSetup).toBeNull();

    const local = fx.restart({ localMode: true, devGithubToken });
    const request = (user: string, body: unknown, raw?: string) => local.routes().request(`${FACTORY_API_BASE}/setup/dev-github-token`, {
      method: "POST", headers: { "x-test-user": user, "content-type": "application/json" }, body: raw ?? JSON.stringify(body),
    });
    const status = async (user: string) => FactoryStatusResponseSchema.parse(await (await local.routes().request(`${FACTORY_API_BASE}/status`, {
      headers: { "x-test-user": user },
    })).json());
    expect((await status("user_owner")).localSetup).toEqual({ githubToken: false });
    expect((await status("user_owner")).integrations.github).toBe(false);
    expect((await status("user_member")).localSetup).toBeNull();

    expect((await request("user_member", { token })).status).toBe(403);
    expect((await request("user_owner", { token: "ghp_short" })).status).toBe(400);
    expect((await request("user_owner", null, JSON.stringify({ token: "x".repeat(20_000) }))).status).toBe(413);
    expect(saved).toEqual([]);

    const ok = await request("user_owner", { token });
    expect(ok.status).toBe(200);
    const text = await ok.text();
    expect(JSON.parse(text)).toEqual({ saved: true });
    expect(text).not.toContain(token);
    expect(saved).toEqual([token]);
    const after = await status("user_owner");
    expect(after.localSetup).toEqual({ githubToken: true });
    expect(after.integrations.github).toBe(true);
    expect(JSON.stringify(after)).not.toContain(token);
  });
});

describe("factory status: platform access", () => {
  const status = async (coordinator: CoordinatorFixture["coordinator"], user = "user_owner") => FactoryStatusResponseSchema.parse(
    await (await coordinator.routes().request(`${FACTORY_API_BASE}/status`, { headers: { "x-test-user": user } })).json(),
  );

  // Fault: Control Tower offers the factory to an owner the software-factory flag turned off, or hides it from one it turned on.
  it("reports the owner's software-factory flag from the platform", async () => {
    expect(await status(fx.restart({ platformAccess: async () => true }))).toMatchObject({ available: true, code: null, role: "owner" });
    expect(await status(fx.restart({ platformAccess: async () => false }))).toMatchObject({ available: false, code: "factory_not_enabled", role: "owner" });
    expect(await status(fx.restart({ platformAccess: async () => false }), "user_member")).toMatchObject({ available: false, code: "factory_not_enabled", role: "member" });
  });

  // Fault: before the platform ever answers, the factory looks available.
  it("reports factory_unavailable while the platform's answer is unknown", async () => {
    expect(await status(fx.restart({ platformAccess: async () => null }))).toMatchObject({ available: false, code: "factory_unavailable" });
  });
});
