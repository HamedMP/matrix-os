import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpControlTowerClient } from "../../../packages/ui/src/control-tower/http-client";
import { ControlTowerRequestError, type ControlTowerEvent } from "../../../packages/ui/src/control-tower/client";
import { createControlTowerEventFeed, parseControlTowerEventFrame } from "../../../packages/ui/src/control-tower/event-feed";
import { fixtureEmployee } from "../../../packages/ui/src/control-tower/fixture-data";

const GATEWAY = "https://app.matrix-os.com/vm/hamed";
const STATUS = { available: true, code: null, role: "owner", localMode: false, integrations: { github: true, linear: false, slack: false } };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recorder(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error("no response queued");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

afterEach(() => vi.useRealTimers());

describe("createHttpControlTowerClient", () => {
  it("reads the coordinator status with a timeout, no redirects and the contract schema", async () => {
    const { calls, fetch } = recorder([json(STATUS)]);
    const client = createHttpControlTowerClient({ gatewayUrl: `${GATEWAY}/`, fetch });
    await expect(client.getStatus()).resolves.toMatchObject({ role: "owner", available: true });
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/status`);
    expect(calls[0]!.init.redirect).toBe("error");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  // Fault detected: a restore dropped the version the owner saw, so the gateway could not refuse a stale restore.
  it("posts the restore base version only when the caller has one", async () => {
    const summary = { kind: "role", id: "engineer", name: "Engineer", version: 3, valid: true, issues: [], origin: "owner", updatedAt: "2026-11-29T10:00:00.000Z" };
    const { calls, fetch } = recorder([json({ version: 3, summary }), json({ version: 4, summary: { ...summary, version: 4 } })]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await expect(client.restore("role", "engineer", 1, 2)).resolves.toMatchObject({ version: 3 });
    await expect(client.restore("role", "engineer", 1)).resolves.toMatchObject({ version: 4 });
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/roles/engineer/restore`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ version: 1, baseVersion: 2 });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ version: 1 });
  });

  // Fault detected: the token went to the wrong path, without a timeout, or a response could echo it into client state.
  it("posts the development GitHub token to the owner setup route and keeps nothing from the response", async () => {
    const token = `github_pat_${"A".repeat(22)}_${"b".repeat(59)}`;
    const { calls, fetch } = recorder([json({ saved: true }), json({ saved: true, token })]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await expect(client.saveDevGithubToken(token)).resolves.toBeUndefined();
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/setup/dev-github-token`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ token });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    await expect(client.saveDevGithubToken(token)).rejects.toBeInstanceOf(ControlTowerRequestError);
  });

  it("maps known error codes to fixed copy and everything else to the generic line", async () => {
    const { fetch } = recorder([
      json({ error: { code: "owner_only" } }, 403),
      json({ error: "relation \"factory_runs\" does not exist at /home/matrix/home" }, 500),
      json({ unexpected: true }),
      new TypeError("fetch failed: ECONNREFUSED"),
    ]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await expect(client.listEmployees()).rejects.toMatchObject({ code: "owner_only", message: "Only the owner can do this." });
    await expect(client.listEmployees()).rejects.toMatchObject({ code: null, message: "Something went wrong in the factory." });
    await expect(client.getStatus()).rejects.toBeInstanceOf(ControlTowerRequestError);
    await expect(client.getStatus()).rejects.toMatchObject({ message: "Something went wrong in the factory." });
  });

  it("refuses malformed ids before any request is sent", async () => {
    const { calls, fetch } = recorder([]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await expect(client.getRun("../../admin")).rejects.toMatchObject({ code: "not_found" });
    await expect(client.getFile("role", "Engineer/../x")).rejects.toMatchObject({ code: "not_found" });
    await expect(client.listMessages({})).rejects.toMatchObject({ code: "invalid_request" });
    expect(calls).toHaveLength(0);
  });

  it("posts messages to a run thread or an employee thread with a fresh client message id", async () => {
    const message = {
      id: "msg_abcdef1", threadId: "thr_abcdef1", seq: 1, author: "user:hamed", authorName: "Hamed", member: true, channel: "control_tower",
      body: "use the toggle", command: null, questionId: null, agentDelivery: "pending", deliveries: {}, createdAt: "2026-11-29T10:00:00.000Z",
    };
    const { calls, fetch } = recorder([json({ message, duplicate: false }), json({ message, duplicate: false })]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await client.postMessage({ threadId: "thr_abcdef1" }, { body: "use the toggle" });
    await client.postMessage({ employeeId: "emp_abcdef1" }, { body: "status?" });
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/threads/thr_abcdef1/messages`);
    expect(calls[1]!.url).toBe(`${GATEWAY}/api/factory/employees/emp_abcdef1/messages`);
    const first = JSON.parse(String(calls[0]!.init.body));
    const second = JSON.parse(String(calls[1]!.init.body));
    expect(first.clientMessageId).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
    expect(first.clientMessageId).not.toBe(second.clientMessageId);
  });

  it("provisions a factory computer through the surface adapter before registering the hire", async () => {
    const employee = fixtureEmployee({ id: "emp_ada0001", name: "Ada", runtimeSlot: "factory-ada" });
    const { calls, fetch } = recorder([json({ employee })]);
    const provisionComputer = vi.fn(async () => ({ machineId: "m_1", runtimeSlot: "factory-ada", status: "provisioning" as const, duplicate: false }));
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch, provisioner: { provisionComputer } });
    await client.hireEmployee({ name: "Ada", accessSource: "own_login", roles: [{ roleId: "engineer" }] });
    expect(provisionComputer).toHaveBeenCalledWith(expect.objectContaining({ employeeName: "Ada" }));
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ name: "Ada", runtimeSlot: "factory-ada", roles: [{ roleId: "engineer" }] });
    expect(body.clientRequestId).toBe(provisionComputer.mock.calls[0]![0].clientRequestId);
  });

  it("sends the chosen access source to the platform so a Matrix AI hire gets funded inference", async () => {
    const employee = fixtureEmployee({ id: "emp_rex0001", name: "Rex", runtimeSlot: "factory-rex" });
    const { fetch } = recorder([json({ employee })]);
    const provisionComputer = vi.fn(async () => ({ machineId: "m_2", runtimeSlot: "factory-rex", status: "provisioning" as const, duplicate: false }));
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch, provisioner: { provisionComputer } });
    await client.hireEmployee({ name: "Rex", accessSource: "matrix_ai", roles: [{ roleId: "reviewer" }] });
    expect(provisionComputer).toHaveBeenCalledWith(expect.objectContaining({ employeeName: "Rex", accessSource: "matrix_ai" }));
  });

  // Fault detected: a retry after the computer was provisioned but registration failed asked the platform for a second paid computer.
  it("retries a failed hire with the same request id and provisioned slot, and starts fresh after it succeeds", async () => {
    const employee = fixtureEmployee({ id: "emp_ada0001", name: "Ada", runtimeSlot: "factory-ada" });
    const { calls, fetch } = recorder([json({ error: { code: "generic" } }, 500), json({ employee }), json({ employee })]);
    let slot = 0;
    const provisionComputer = vi.fn(async () => ({ machineId: `m_${slot}`, runtimeSlot: `factory-ada${(slot += 1)}`, status: "provisioning" as const, duplicate: false }));
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch, provisioner: { provisionComputer } });
    const input = { name: "Ada", accessSource: "own_login" as const, roles: [{ roleId: "engineer" }] };
    await expect(client.hireEmployee(input)).rejects.toBeInstanceOf(ControlTowerRequestError);
    await client.hireEmployee(input);
    const [failed, retried] = calls.map((call) => JSON.parse(String(call.init.body)));
    expect(provisionComputer).toHaveBeenCalledTimes(1);
    expect(retried.clientRequestId).toBe(failed.clientRequestId);
    expect(retried.runtimeSlot).toBe(failed.runtimeSlot);
    await client.hireEmployee(input);
    expect(provisionComputer).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(calls[2]!.init.body)).clientRequestId).not.toBe(failed.clientRequestId);
  });

  it("hires a local employee without provisioning, and refuses a platform hire without an adapter", async () => {
    const employee = fixtureEmployee({ id: "emp_lin0001", name: "Lin", local: true });
    const { calls, fetch } = recorder([json({ employee })]);
    const client = createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch });
    await client.hireEmployee({ name: "Lin", local: true, accessSource: "own_login", roles: [{ roleId: "engineer" }] });
    expect(JSON.parse(String(calls[0]!.init.body)).runtimeSlot).toBeUndefined();
    await expect(client.hireEmployee({ name: "Rex", accessSource: "matrix_ai", roles: [{ roleId: "reviewer" }] }))
      .rejects.toMatchObject({ code: "provisioning_refused" });
  });
});

describe("Control Tower event feed", () => {
  it("parses valid frames and drops malformed or unknown ones", () => {
    expect(parseControlTowerEventFrame(`event: x\ndata: {"type":"run.updated","runId":"run_abcdef1","revision":2,"at":"2026-11-29T10:00:00.000Z"}`))
      .toMatchObject({ type: "run.updated", runId: "run_abcdef1" });
    expect(parseControlTowerEventFrame("data: {not json")).toBeNull();
    expect(parseControlTowerEventFrame(`data: {"type":"run.deleted","runId":"run_abcdef1"}`)).toBeNull();
    expect(parseControlTowerEventFrame(": keepalive")).toBeNull();
  });

  it("delivers a resync on connect, then each event, and stops when the last listener leaves", async () => {
    const encoder = new TextEncoder();
    let close: (() => void) | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: {"type":"employee.updated","employeeId":"emp_abcdef1","revision":3,"at":"2026-11-29T10:00:00.000Z"}\n\n`));
        close = () => controller.close();
      },
    });
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => close?.());
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof globalThis.fetch;
    const feed = createControlTowerEventFeed({ url: `${GATEWAY}/api/factory/events`, fetch, retryMs: 60_000 });
    const events: ControlTowerEvent[] = [];
    const unsubscribe = feed.subscribe((event) => events.push(event));
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events[0]).toEqual({ type: "resync" });
    expect(events[1]).toMatchObject({ type: "employee.updated", revision: 3 });
    unsubscribe();
    expect(fetch).toHaveBeenCalledTimes(1);
    feed.close();
  });
});
