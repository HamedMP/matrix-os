import { createServer, type ServerResponse } from "node:http";
import { EventEmitter, once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { supervisedToolApproval, supervisedToolApprovalCopy, type AgentThreadEvent, type AgentThreadSummary, type CreateAgentThreadRequest } from "@matrix-os/contracts";
import { parseCodingAgentProviderEventBatch } from "../../packages/gateway/src/coding-agents/provider-adapter.js";
import { createOpenCodeCodingAgentProvider, type OpenCodeSpawnFn } from "../../packages/gateway/src/coding-agents/opencode-provider.js";
import { createOpenCodeServerProcess } from "../../packages/gateway/src/coding-agents/opencode-server-process.js";

// User outcome: "Run the shell command echo hi" on OpenCode in supervised Chat shows the
// approval card, and the owner's choice is what OpenCode receives. Only the OpenCode
// HTTP server is faked (a real loopback server speaking the 1.19 wire shapes).

const principal = { userId: "owner", source: "jwt" as const };
const thread: AgentThreadSummary = { id: "thread_http_approval", providerId: "opencode", title: "Shell", status: "queued", attention: "none", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
const supervised: Partial<CreateAgentThreadRequest> = { sandboxMode: "workspace_write", approvalPolicy: "on_request" };

async function openCodeServer() {
  let authorization = ""; let stream: ServerResponse | undefined; let prompt: ServerResponse | undefined;
  let permission: unknown;
  const replies: unknown[] = [];
  const server = createServer(async (req, res) => {
    if (!authorization || req.headers.authorization !== authorization) { res.writeHead(401).end(); return; }
    let body = ""; for await (const chunk of req) body += chunk;
    res.setHeader("content-type", "application/json");
    if (req.url === "/session" && req.method === "POST") { permission = JSON.parse(body).permission; res.end(JSON.stringify({ id: "ses_appr" })); return; }
    if (req.url === "/session/ses_appr") { res.end(JSON.stringify({ id: "ses_appr", directory: "/work/repo", permission })); return; }
    if (req.url === "/event") {
      res.setHeader("content-type", "text/event-stream"); res.flushHeaders(); stream = res;
      res.write('data: {"type":"server.connected","properties":{}}\n\n'); return;
    }
    if (req.url === "/session/ses_appr/message") {
      prompt = res;
      stream!.write(`data: ${JSON.stringify({ type: "permission.asked", properties: { id: "per_http1", sessionID: "ses_appr", permission: "bash", patterns: ["echo hi"], metadata: { command: "echo hi" }, always: ["echo *"], tool: { messageID: "msg_1", callID: "call_1" } } })}\n\n`);
      return;
    }
    if (req.url === "/permission/per_http1/reply") {
      const reply = JSON.parse(body).reply as string; replies.push(JSON.parse(body));
      stream!.write(`data: ${JSON.stringify({ type: "permission.replied", properties: { sessionID: "ses_appr", requestID: "per_http1", reply } })}\n\n`);
      const state = reply === "once"
        ? { status: "completed", input: { command: "echo hi" }, output: "hi\n" }
        : { status: "error", input: { command: "echo hi" }, error: "The user rejected permission to use this specific tool call." };
      prompt!.end(JSON.stringify({ info: { role: "assistant" }, parts: [
        { id: "part_tool", type: "tool", tool: "bash", callID: "call_1", state },
        ...(reply === "once" ? [{ id: "part_text", type: "text", text: "It printed hi.", time: { end: 1 } }] : []),
      ] }));
      res.end("true"); return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Test server missing");
  const native = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: (signal: NodeJS.Signals) => void };
  native.stdout = new EventEmitter(); native.stderr = new EventEmitter();
  native.kill = () => { server.closeAllConnections(); queueMicrotask(() => native.emit("exit", 0)); };
  const issued: unknown[] = [];
  const adapter = createOpenCodeCodingAgentProvider({
    homePath: "/owner", resolveProjectPath: async () => "/work/repo", resolveCredentialLaunch: async () => ({ env: {} }),
    issueMatrixCoreMcp: (input) => { issued.push(input); return null; },
    spawnFn: (command, args, options) => createOpenCodeServerProcess(command, args, options, { spawn: (_command, _args, spawnOptions) => {
      authorization = `Basic ${Buffer.from(`opencode:${spawnOptions.env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
      queueMicrotask(() => native.stdout.emit("data", Buffer.from(`opencode server listening on http://127.0.0.1:${address.port}\n`)));
      return native as never;
    } }),
  });
  return { adapter, replies, issued, permission: () => permission, close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

async function runWithDecision(decision: "approve" | "decline") {
  const fixture = await openCodeServer();
  let sequence = 0;
  const context = { principal, thread, now: () => new Date(), nextEventId: () => `evt_http_appr_${++sequence}` };
  const observed: AgentThreadEvent[] = [];
  try {
    const running = Promise.resolve(fixture.adapter.startThread({ ...context, request: { providerId: "opencode", projectId: "project", prompt: "Run the shell command echo hi", ...supervised, clientRequestId: "req_http_appr" }, publishEvents: batch => { observed.push(...parseCodingAgentProviderEventBatch(batch, thread.id).events); } }));
    await vi.waitFor(() => expect(observed.some(event => event.type === "approval.requested")).toBe(true));
    const requested = observed.find(event => event.type === "approval.requested");
    if (requested?.type !== "approval.requested") throw new Error("Approval missing");
    const decided = await fixture.adapter.submitApproval!({ ...context, approvalId: requested.approval.approvalId, request: { decision, clientRequestId: "req_http_decide", correlationId: requested.approval.correlationId } });
    const result = await running;
    return { fixture, observed, requested, decided, result };
  } finally { await fixture.close(); }
}

describe("OpenCode supervised approvals through the provider", () => {
  it("shows the shared Run a command card and Allow once lets the shell command run", async () => {
    const { fixture, observed, requested, decided, result } = await runWithDecision("approve");
    expect(fixture.permission()).toEqual(expect.arrayContaining([{ permission: "bash", pattern: "*", action: "ask" }]));
    expect(requested.approval).toMatchObject({
      title: "Run a command · “echo hi”",
      safeDescription: supervisedToolApprovalCopy("Bash").summary,
      risk: "high", actionKind: "command", allowedDecisions: ["approve", "decline", "cancel"],
    });
    // The title renders the shared supervised tool card, with Allow once and Decline.
    expect(supervisedToolApproval({ title: requested.approval.title, pending: true, allowedDecisions: requested.approval.allowedDecisions }))
      .toMatchObject({ kind: "waiting", bar: "Run a command", allowOnce: true, decline: true });
    expect(decided).toEqual([]);
    expect(fixture.replies).toEqual([{ reply: "once" }]);
    // Core tool calls are not gated by this bridge, so the grant stays discovery-only.
    expect(fixture.issued).toEqual([{ runId: thread.id, sandboxMode: "read_only" }]);
    expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "thread.completed", outcome: "completed" })]));
    expect(observed).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool.completed", outcome: "success" }),
      expect.objectContaining({ type: "assistant.text.delta", delta: "It printed hi." }),
    ]));
  });

  it("Decline replies reject and the command never runs", async () => {
    const { fixture, observed, result } = await runWithDecision("decline");
    expect(fixture.replies).toEqual([{ reply: "reject" }]);
    expect(observed).toEqual(expect.arrayContaining([expect.objectContaining({ type: "tool.completed", outcome: "failed" })]));
    expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "thread.completed" })]));
  });

  it("refuses a decision when no OpenCode run is active", async () => {
    const fixture = await openCodeServer();
    try {
      await expect(Promise.resolve(fixture.adapter.submitApproval!({ principal, thread, now: () => new Date(), nextEventId: () => "evt_none", approvalId: "appr_opencode_missing", request: { decision: "approve", clientRequestId: "req_none", correlationId: "corr_opencode_missing" } }))).rejects.toThrow();
    } finally { await fixture.close(); }
  });
});

describe("OpenCode permission modes", () => {
  function capture() {
    const profiles: Array<string | undefined> = [];
    const spawnFn: OpenCodeSpawnFn = (_command, _args, options) => {
      profiles.push((options as { permissionProfile?: string }).permissionProfile);
      const stdout = new EventEmitter(); const exit: Array<(code: number | null) => void> = [];
      queueMicrotask(() => { stdout.emit("data", Buffer.from(`${JSON.stringify({ type: "step_start", sessionID: "ses_mode" })}\n`)); stdout.emit("end"); exit.forEach(listener => listener(0)); });
      return { stdout, stderr: new EventEmitter(), once(event: string, listener: never) { if (event === "exit") exit.push(listener); }, kill() { queueMicrotask(() => exit.forEach(listener => listener(null))); } } as never;
    };
    const adapter = createOpenCodeCodingAgentProvider({ homePath: "/owner", spawnFn, resolveProjectPath: async () => "/work/repo", resolveCredentialLaunch: async () => ({ env: {} }) });
    return { adapter, profiles };
  }
  const context = () => { let sequence = 0; return { principal, thread, now: () => new Date(), nextEventId: () => `evt_mode_${++sequence}` }; };

  it.each([
    [{ sandboxMode: "workspace_write" }],
    [{ sandboxMode: "workspace_write", approvalPolicy: "on_failure" }],
    [{ sandboxMode: "workspace_write", approvalPolicy: "never" }],
    [{ sandboxMode: "full_access", approvalPolicy: "never" }],
    [{ sandboxMode: "full_access", approvalPolicy: "on_request" }],
  ] as const)("fails closed before spawn for unsupported mode %j", async (mode) => {
    const { adapter, profiles } = capture();
    const start = await adapter.startThread({ ...context(), request: { providerId: "opencode", prompt: "x", clientRequestId: "req_mode", ...mode } });
    expect(profiles).toEqual([]);
    expect(start.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "thread.error", error: expect.objectContaining({ code: "sandbox_unavailable" }) })]));
    const resumed = await adapter.resumeTurn!({ ...context(), turn: { turnId: "turn_mode", message: "x", ...mode }, resumeState: { conversationId: JSON.stringify({ s: "ses_mode", c: "/work/repo" }) }, signal: AbortSignal.timeout(1_000) });
    expect(resumed.outcome).toBe("failed");
    expect(profiles).toEqual([]);
  });

  it("starts and resumes supervised runs with the supervised profile, and read-only runs read-only", async () => {
    const { adapter, profiles } = capture();
    const resumeState = { conversationId: JSON.stringify({ s: "ses_mode", c: "/work/repo" }) };
    await adapter.startThread({ ...context(), request: { providerId: "opencode", prompt: "x", clientRequestId: "req_mode", ...supervised } });
    await adapter.resumeTurn!({ ...context(), turn: { turnId: "turn_sup", message: "x", ...supervised }, resumeState, signal: AbortSignal.timeout(1_000) });
    await adapter.startThread({ ...context(), request: { providerId: "opencode", prompt: "x", clientRequestId: "req_mode", sandboxMode: "read_only" } });
    await adapter.resumeTurn!({ ...context(), turn: { turnId: "turn_ro", message: "x", sandboxMode: "read_only" }, resumeState, signal: AbortSignal.timeout(1_000) });
    expect(profiles).toEqual(["supervised", "supervised", "read_only", "read_only"]);
  });
});
