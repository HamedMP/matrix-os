import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOpenCodeServerProcess,
  OPENCODE_READ_ONLY_PERMISSIONS,
} from "../../packages/gateway/src/coding-agents/opencode-server-process.js";
import { OPENCODE_SUPERVISED_PERMISSIONS } from "../../packages/gateway/src/coding-agents/opencode-permissions.js";

// User outcome: on OpenCode "supervised", shell commands, file edits and web fetches
// wait for the owner's decision, and only that decision reaches OpenCode.
// Only the OpenCode HTTP server is faked, at the fetch/event-stream boundary.

type Line = Record<string, any>;

function fixture(options: { profile?: "read_only" | "supervised"; echoRules?: unknown[] } = {}) {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.kill = vi.fn(() => { queueMicrotask(() => child.emit("exit", 0)); });
  const spawn = vi.fn(() => {
    queueMicrotask(() => child.stdout.emit("data", Buffer.from("opencode server listening on http://127.0.0.1:42102\n")));
    return child;
  });
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let complete!: (response: Response) => void;
  let created: unknown[] = [];
  const replies: Array<{ id: string; body: unknown }> = [];
  const send = (type: string, properties: unknown) => {
    if (stream.desiredSize === null) return false;
    stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, properties })}\n\n`));
    return true;
  };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/session") {
      created = JSON.parse(String(init.body)).permission;
      return Response.json({ id: "ses_perm" });
    }
    if (path === "/session/ses_perm" && init.method === "GET") {
      return Response.json({ id: "ses_perm", directory: "/work/repo", permission: options.echoRules ?? created });
    }
    if (path === "/event") return new Response(new ReadableStream({ start(controller) { stream = controller; } }), { headers: { "content-type": "text/event-stream" } });
    if (path === "/session/ses_perm/message") return new Promise<Response>(resolve => { complete = resolve; });
    const reply = /^\/permission\/([^/]+)\/reply$/.exec(path);
    if (reply) {
      replies.push({ id: decodeURIComponent(reply[1]!), body: JSON.parse(String(init.body)) });
      return Response.json(true);
    }
    throw new Error(`Unexpected endpoint ${path}`);
  });
  const process = createOpenCodeServerProcess(
    "opencode", ["run", "--format", "json", "Run echo hi"],
    { cwd: "/work/repo", env: { HOME: "/owner" }, ...(options.profile ? { permissionProfile: options.profile } : {}) },
    { spawn: spawn as never, fetch: fetch as never },
  );
  const lines: Line[] = [];
  process.stdout.on("data", chunk => {
    for (const text of chunk.toString().split("\n")) if (text.trim()) lines.push(JSON.parse(text));
  });
  const exited = new Promise<number | null>(resolve => process.once("exit", resolve));
  const finishMessage = () => complete(Response.json({ info: { id: "msg_done", role: "assistant" }, parts: [{ id: "part_done", type: "text", text: "hi", time: { end: 1 } }] }));
  const ask = (id: string, overrides: Record<string, unknown> = {}) => send("permission.asked", {
    id, sessionID: "ses_perm", permission: "bash", patterns: ["echo hi"], metadata: { command: "echo hi" },
    always: ["echo *"], tool: { messageID: "msg_tool", callID: `call_${id}` }, ...overrides,
  });
  const ready = () => vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/message"))).toBe(true));
  const requested = () => lines.filter(line => line.type === "matrix.approval.requested");
  return { process, lines, exited, fetch, child, send, ask, ready, replies, requested, finishMessage, created: () => created };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("OpenCode supervised permission bridge", () => {
  it("creates and verifies the supervised rule set: reads run, shell/edit/web fetch ask, everything else denied", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    expect(run.created()).toEqual(OPENCODE_SUPERVISED_PERMISSIONS);
    expect(OPENCODE_SUPERVISED_PERMISSIONS).toEqual([
      ...OPENCODE_READ_ONLY_PERMISSIONS,
      { permission: "bash", pattern: "*", action: "ask" },
      { permission: "edit", pattern: "*", action: "ask" },
      { permission: "webfetch", pattern: "*", action: "ask" },
    ]);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("refuses to prompt when the session does not echo the supervised rules back", async () => {
    const run = fixture({ profile: "supervised", echoRules: OPENCODE_READ_ONLY_PERMISSIONS });
    expect(await run.exited).toBe(1);
    expect(run.fetch.mock.calls.some(([url]) => String(url).endsWith("/message"))).toBe(false);
  });

  it("keeps the read-only rule set when no supervised profile is requested", async () => {
    const run = fixture();
    await run.ready();
    expect(run.created()).toEqual(OPENCODE_READ_ONLY_PERMISSIONS);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("turns a native ask into one pending approval, and Allow once replies once and lets the run finish", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_allow1");
    run.ask("per_allow1"); // duplicate delivery of the same native ask
    await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
    const approval = run.requested()[0]!;
    expect(approval).toMatchObject({ sessionID: "ses_perm", permission: "bash", subject: "echo hi" });
    expect(approval.approvalId).toMatch(/^appr_opencode_[0-9a-f]{32}$/);
    expect(approval.correlationId).toMatch(/^corr_opencode_[0-9a-f]{32}$/);
    await run.process.submitApproval!(approval.approvalId, { decision: "approve", correlationId: approval.correlationId });
    expect(run.replies).toEqual([{ id: "per_allow1", body: { reply: "once" } }]);
    run.send("permission.replied", { sessionID: "ses_perm", requestID: "per_allow1", reply: "once" });
    run.finishMessage();
    expect(await run.exited).toBe(0);
    expect(run.lines.some(line => line.type === "matrix.approval.resolved")).toBe(false);
    expect(run.lines.some(line => line.type === "text" && line.part.text === "hi")).toBe(true);
  });

  it("Decline replies reject", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_decline1");
    await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
    const approval = run.requested()[0]!;
    await run.process.submitApproval!(approval.approvalId, { decision: "decline", correlationId: approval.correlationId });
    expect(run.replies).toEqual([{ id: "per_decline1", body: { reply: "reject" } }]);
    run.finishMessage();
    expect(await run.exited).toBe(0);
  });

  it("ignores late, duplicate, unknown and mis-correlated decisions without replying to OpenCode", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_late1");
    await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
    const approval = run.requested()[0]!;
    await expect(run.process.submitApproval!(approval.approvalId, { decision: "approve", correlationId: "corr_opencode_other" })).rejects.toThrow();
    await expect(run.process.submitApproval!("appr_opencode_unknown", { decision: "approve", correlationId: approval.correlationId })).rejects.toThrow();
    await expect(run.process.submitApproval!(approval.approvalId, { decision: "approve_for_session", correlationId: approval.correlationId })).rejects.toThrow();
    expect(run.replies).toEqual([]);
    await run.process.submitApproval!(approval.approvalId, { decision: "approve", correlationId: approval.correlationId });
    await expect(run.process.submitApproval!(approval.approvalId, { decision: "decline", correlationId: approval.correlationId })).rejects.toThrow();
    expect(run.replies).toEqual([{ id: "per_late1", body: { reply: "once" } }]);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("ignores asks from another session and asks with an unsafe request id", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.send("permission.asked", { id: "per_foreign1", sessionID: "ses_other", permission: "bash", patterns: ["rm -rf /"], metadata: {}, always: [] });
    run.ask("per_../../session");
    run.ask("per_ok1");
    await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
    expect(run.requested()[0]!.subject).toBe("echo hi");
    expect(run.replies).toEqual([]);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("rejects permissions outside shell, edit and web fetch immediately, with no card", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_external1", { permission: "external_directory", patterns: ["/etc/*"], metadata: {} });
    await vi.waitFor(() => expect(run.replies).toEqual([{ id: "per_external1", body: { reply: "reject" } }]));
    expect(run.requested()).toEqual([]);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("replies reject for every pending approval when the run is stopped, then refuses later decisions", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_stop1");
    run.ask("per_stop2", { permission: "edit", patterns: ["notes.txt"], metadata: { filepath: "/work/repo/notes.txt", diff: "+secret" } });
    await vi.waitFor(() => expect(run.requested()).toHaveLength(2));
    expect(run.requested()[1]).toMatchObject({ permission: "edit", subject: "notes.txt" });
    expect(JSON.stringify(run.lines)).not.toContain("+secret");
    run.process.kill("SIGTERM");
    await run.exited;
    await vi.waitFor(() => expect(run.replies).toEqual([
      { id: "per_stop1", body: { reply: "reject" } },
      { id: "per_stop2", body: { reply: "reject" } },
    ]));
    const approval = run.requested()[0]!;
    await expect(run.process.submitApproval!(approval.approvalId, { decision: "approve", correlationId: approval.correlationId })).rejects.toThrow();
    expect(run.replies).toHaveLength(2);
  });

  it("caps pending approvals per run and rejects the overflow natively", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    for (let index = 1; index <= 17; index += 1) run.ask(`per_cap${index}`);
    await vi.waitFor(() => expect(run.replies).toEqual([{ id: "per_cap17", body: { reply: "reject" } }]));
    expect(run.requested()).toHaveLength(16);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("withdraws a pending approval when OpenCode resolves it natively", async () => {
    const run = fixture({ profile: "supervised" });
    await run.ready();
    run.ask("per_sibling1");
    await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
    const approval = run.requested()[0]!;
    run.send("permission.replied", { sessionID: "ses_perm", requestID: "per_sibling1", reply: "reject" });
    await vi.waitFor(() => expect(run.lines).toContainEqual({ type: "matrix.approval.resolved", sessionID: "ses_perm", approvalId: approval.approvalId, decision: "cancel" }));
    await expect(run.process.submitApproval!(approval.approvalId, { decision: "approve", correlationId: approval.correlationId })).rejects.toThrow();
    expect(run.replies).toEqual([]);
    run.process.kill("SIGTERM");
    await run.exited;
  });

  it("rejects an approval nobody answers within ten minutes", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
    const run = fixture({ profile: "supervised" });
    try {
      await run.ready();
      run.ask("per_timeout1");
      await vi.waitFor(() => expect(run.requested()).toHaveLength(1));
      // vi.waitFor advances fake time while polling, so leave a margin on both sides.
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1_000);
      expect(run.replies).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(run.replies).toEqual([{ id: "per_timeout1", body: { reply: "reject" } }]));
      expect(run.lines).toContainEqual(expect.objectContaining({ type: "matrix.approval.resolved", decision: "cancel" }));
    } finally { run.process.kill("SIGTERM"); vi.clearAllTimers(); }
  });

  it("rejects any ask natively on a read-only session", async () => {
    const run = fixture();
    await run.ready();
    run.ask("per_readonly1");
    await vi.waitFor(() => expect(run.replies).toEqual([{ id: "per_readonly1", body: { reply: "reject" } }]));
    expect(run.requested()).toEqual([]);
    run.process.kill("SIGTERM");
    await run.exited;
  });
});
