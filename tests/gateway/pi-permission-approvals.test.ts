import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SUPERVISED_TOOL_APPROVAL_TTL_MS,
  supervisedToolApproval,
  type AgentThreadEvent,
  type AgentThreadSummary,
  type ApprovalDecisionRequest,
} from "@matrix-os/contracts";
import { createPiCodingAgentProvider, type PiSpawnFn } from "../../packages/gateway/src/coding-agents/pi-provider";
import { createPiOwnedExtension } from "../../packages/gateway/src/coding-agents/pi-owned-extension";
import { createPiApprovalControl } from "../../packages/gateway/src/coding-agents/pi-permissions";

// Fault model: a supervised Pi Chat run that cannot ask runs shell/edit/write unconfined
// (or not at all), shows the wrong card, or lets a stale/forged decision through.
// The real provider runs against a fake Pi process speaking the 1.6.0 RPC frames
// captured in studio-v2-swarm/handoff/ws5-pi-approvals-spike.md.

const now = () => new Date("2026-12-09T12:00:00.000Z");
const principal = { userId: "owner_user", source: "jwt" as const };
const thread: AgentThreadSummary = { id: "thread_pi_approval", providerId: "pi", title: "Approvals", status: "running", attention: "none", createdAt: now().toISOString(), updatedAt: now().toISOString() };
const HOME = "/home/matrix/home";
const NATIVE_ID = "973a53e2-4961-47b6-8c42-1291a40997e7";
const confirm = (id: string, tool: string, subject?: string) => ({
  type: "extension_ui_request", id, method: "confirm", title: "matrix.tool_approval",
  message: JSON.stringify({ tool, ...(subject === undefined ? {} : { subject }) }), timeout: 630_000,
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function fixture(mode: { sandboxMode?: "read_only" | "workspace_write" | "full_access"; approvalPolicy?: "on_request" | "on_failure" | "never" } = { sandboxMode: "workspace_write", approvalPolicy: "on_request" }) {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const lifecycle = new EventEmitter();
  const frames: Record<string, unknown>[] = [];
  const kill = vi.fn((signal: string) => queueMicrotask(() => lifecycle.emit("exit", null, signal)));
  const spawn = vi.fn<PiSpawnFn>(() => ({ stdout, stderr, once: lifecycle.once.bind(lifecycle), kill,
    stdin: { write: (line: string) => { frames.push(JSON.parse(line)); return true; } },
  }));
  const provider = createPiCodingAgentProvider({ homePath: HOME, spawnFn: spawn, killGraceMs: 5, resolveProjectPath: async () => `${HOME}/projects/app` });
  const events: AgentThreadEvent[] = [];
  let id = 0;
  const nextEventId = () => `evt_pi_${++id}`;
  const pending = provider.startThread({ principal, thread, request: { providerId: "pi", prompt: "Run echo hi", projectId: "app", clientRequestId: "req_pi_approval", ...mode }, now, nextEventId, publishEvents: async batch => { events.push(...batch.events); } });
  const decide = (approvalId: string, request: Partial<ApprovalDecisionRequest> & Pick<ApprovalDecisionRequest, "decision">) =>
    provider.submitApproval!({ principal, thread, approvalId, request: { clientRequestId: `req_${request.decision}`, correlationId: "", ...request } as ApprovalDecisionRequest, now, nextEventId });
  return {
    provider, frames, spawn, kill, events, pending, nextEventId, decide,
    emit: (event: unknown) => stdout.emit("data", Buffer.from(`${JSON.stringify(event)}\n`)),
    args: () => spawn.mock.calls[0]![1],
    requested: () => events.filter((e): e is Extract<AgentThreadEvent, { type: "approval.requested" }> => e.type === "approval.requested"),
    responses: () => frames.filter(frame => frame.type === "extension_ui_response"),
  };
}

async function settle(f: ReturnType<typeof fixture>) {
  f.emit({ type: "agent_settled" });
  return f.pending;
}

describe("Pi supervised approvals: launch", () => {
  it("supervised runs add bash, edit and write and load the permission gate last", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    const args = f.args();
    expect(args[args.indexOf("--tools") + 1]).toBe("read,ask_user,bash,edit,write");
    expect(args).toContain("--no-extensions");
    const extensions = args.flatMap((arg, index) => arg === "--extension" ? [args[index + 1]!] : []);
    expect(extensions).toHaveLength(2);
    expect(extensions[0]).toMatch(/ask-user\.ts$/);
    expect(extensions.at(-1)).toMatch(/permission-gate\.mjs$/);
    await settle(f);
  });

  it("read-only runs keep read and ask_user only and do not load the gate", async () => {
    const f = fixture({ sandboxMode: "read_only" });
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    const args = f.args();
    expect(args[args.indexOf("--tools") + 1]).toBe("read,ask_user");
    expect(args.some(arg => arg.endsWith("permission-gate.mjs"))).toBe(false);
    await settle(f);
  });

  it.each([
    { sandboxMode: "workspace_write" as const },
    { sandboxMode: "workspace_write" as const, approvalPolicy: "on_failure" as const },
    { sandboxMode: "workspace_write" as const, approvalPolicy: "never" as const },
    { sandboxMode: "full_access" as const, approvalPolicy: "on_request" as const },
  ])("refuses %o before spawn", async (mode) => {
    const f = fixture(mode);
    const result = await f.pending;
    expect(f.spawn).not.toHaveBeenCalled();
    const events = Array.isArray(result) ? result : result.events;
    expect(events).toContainEqual(expect.objectContaining({ type: "thread.error", error: expect.objectContaining({ code: "sandbox_unavailable" }) }));
  });

  it("resume keeps the profile: supervised loads the gate, unsupported fails before spawn, unset stays read-only", async () => {
    const spawned: string[][] = [];
    const lifecycle = new EventEmitter();
    const stdout = new EventEmitter();
    const spawn = vi.fn<PiSpawnFn>((_command, args) => {
      spawned.push(args);
      queueMicrotask(() => stdout.emit("data", Buffer.from(`${JSON.stringify({ type: "agent_settled" })}\n`)));
      return { stdout, stderr: new EventEmitter(), once: lifecycle.once.bind(lifecycle), kill: () => queueMicrotask(() => lifecycle.emit("exit", null, "SIGTERM")), stdin: { write: () => true } };
    });
    const provider = createPiCodingAgentProvider({ homePath: HOME, spawnFn: spawn, killGraceMs: 5 });
    const resumeState = { conversationId: JSON.stringify({ s: "11111111-2222-3333-4444-555555555555", c: `${HOME}/projects/app` }) };
    let n = 0;
    const resume = (mode: Record<string, string>) => provider.resumeTurn!({ principal, thread, turn: { turnId: `turn_${++n}`, message: "again", ...mode }, resumeState, signal: new AbortController().signal, now, nextEventId: () => `evt_r_${++n}` });
    await resume({ sandboxMode: "workspace_write", approvalPolicy: "on_request" });
    expect(spawned[0]![spawned[0]!.indexOf("--tools") + 1]).toBe("read,ask_user,bash,edit,write");
    expect(spawned[0]!.at(-1)).toMatch(/permission-gate\.mjs$/);
    const refused = await resume({ sandboxMode: "full_access", approvalPolicy: "never" });
    expect(refused.outcome).toBe("failed");
    expect(spawned).toHaveLength(1);
    await resume({});
    expect(spawned[1]![spawned[1]!.indexOf("--tools") + 1]).toBe("read,ask_user");
  });
});

describe("Pi supervised approvals: confirm -> approval card -> reply", () => {
  it("shows the shared supervised card and Allow once replies confirmed true", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(NATIVE_ID, "bash", "echo hi > out.txt"));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(1));
    f.emit(confirm(NATIVE_ID, "bash", "echo hi > out.txt"));
    const { approval } = f.requested()[0]!;
    expect(approval).toMatchObject({
      title: "Run a command · “echo hi > out.txt”", risk: "high", actionKind: "command",
      allowedDecisions: ["approve", "decline", "cancel"],
      approvalId: expect.stringMatching(/^appr_pi_[0-9a-f]{32}$/), correlationId: expect.stringMatching(/^corr_pi_[0-9a-f]{32}$/),
    });
    expect(f.events.some(e => e.type === "user_input.requested")).toBe(false);
    const card = supervisedToolApproval({ title: approval.title, description: approval.safeDescription, pending: true, allowedDecisions: approval.allowedDecisions });
    expect(card).toMatchObject({ kind: "waiting", allowOnce: true, decline: true });

    await expect(f.decide(approval.approvalId, { decision: "approve", correlationId: approval.correlationId })).resolves.toEqual([]);
    expect(f.responses()).toEqual([{ type: "extension_ui_response", id: NATIVE_ID, confirmed: true }]);
    // Late or duplicate decisions are refused and reach Pi no more.
    await expect(f.decide(approval.approvalId, { decision: "decline", correlationId: approval.correlationId })).rejects.toThrow("Pi approval unavailable");
    expect(f.responses()).toHaveLength(1);
    const result = await settle(f);
    expect(Array.isArray(result) ? result : result.events).toContainEqual(expect.objectContaining({ type: "thread.completed", outcome: "completed" }));
  });

  it.each(["decline", "cancel"] as const)("%s replies confirmed false", async (decision) => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(NATIVE_ID, "write", "notes.txt"));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(1));
    const { approval } = f.requested()[0]!;
    expect(approval.title).toBe("Update a file · “notes.txt”");
    expect(approval.actionKind).toBe("file_change");
    await f.decide(approval.approvalId, { decision, correlationId: approval.correlationId });
    expect(f.responses()).toEqual([{ type: "extension_ui_response", id: NATIVE_ID, confirmed: false }]);
    await settle(f);
  });

  it("mis-correlated, unknown and approve_for_session decisions send no reply", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(NATIVE_ID, "edit", "src/app.ts"));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(1));
    const { approval } = f.requested()[0]!;
    await expect(f.decide(approval.approvalId, { decision: "approve", correlationId: "corr_pi_other" })).rejects.toThrow("Pi approval unavailable");
    await expect(f.decide("appr_pi_00000000000000000000000000000000", { decision: "approve", correlationId: approval.correlationId })).rejects.toThrow("Pi approval unavailable");
    await expect(f.decide(approval.approvalId, { decision: "approve_for_session", correlationId: approval.correlationId })).rejects.toThrow("Pi approval unavailable");
    expect(f.responses()).toEqual([]);
    await settle(f);
  });

  it("Stop replies confirmed false for every pending approval before aborting, then refuses decisions", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(uuid(1), "bash", "rm -rf build"));
    f.emit(confirm(uuid(2), "edit", "a.txt"));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(2));
    await f.provider.abortThread({ principal, thread, clientRequestId: "req_stop", now, nextEventId: f.nextEventId });
    const abortIndex = f.frames.findIndex(frame => frame.type === "abort");
    expect(abortIndex).toBeGreaterThan(-1);
    expect(f.frames.slice(0, abortIndex).filter(frame => frame.type === "extension_ui_response")).toEqual([
      { type: "extension_ui_response", id: uuid(1), confirmed: false },
      { type: "extension_ui_response", id: uuid(2), confirmed: false },
    ]);
    const { approval } = f.requested()[0]!;
    await expect(f.decide(approval.approvalId, { decision: "approve", correlationId: approval.correlationId })).rejects.toThrow("Pi approval unavailable");
    await f.pending;
    expect(f.responses().filter(frame => frame.confirmed === true)).toEqual([]);
  });

  it("past 16 pending approvals a confirm is answered false at once, with no card", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    for (let n = 1; n <= 17; n++) f.emit(confirm(uuid(n), "bash", `echo ${n}`));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(16));
    expect(f.responses()).toEqual([{ type: "extension_ui_response", id: uuid(17), confirmed: false }]);
    await settle(f);
  });

  it("an unknown tool or malformed payload is answered false; an unsafe id is never echoed", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(uuid(1), "ls", "."));
    f.emit({ ...confirm(uuid(2), "bash", "echo"), message: "not json" });
    f.emit(confirm("../../etc", "bash", "echo hi"));
    await vi.waitFor(() => expect(f.responses()).toHaveLength(2));
    expect(f.responses()).toEqual([
      { type: "extension_ui_response", id: uuid(1), confirmed: false },
      { type: "extension_ui_response", id: uuid(2), confirmed: false },
    ]);
    expect(f.requested()).toEqual([]);
    expect(f.events.some(e => e.type === "user_input.requested")).toBe(false);
    await settle(f);
  });

  it("a read-only run answers an approval confirm false without a card", async () => {
    const f = fixture({ sandboxMode: "read_only" });
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(NATIVE_ID, "bash", "echo hi"));
    await vi.waitFor(() => expect(f.responses()).toEqual([{ type: "extension_ui_response", id: NATIVE_ID, confirmed: false }]));
    expect(f.requested()).toEqual([]);
    expect(f.events.some(e => e.type === "user_input.requested")).toBe(false);
    await settle(f);
  });

  it("redacts the home path and drops credential-looking subjects from the card", async () => {
    const f = fixture();
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.emit(confirm(uuid(1), "edit", `${HOME}/projects/app/notes.txt`));
    f.emit(confirm(uuid(2), "bash", "curl -H 'Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' https://x"));
    await vi.waitFor(() => expect(f.requested()).toHaveLength(2));
    const [edit, bash] = f.requested().map(event => event.approval.title);
    expect(edit).toMatch(/^Update a file · “/);
    expect(edit).not.toContain(HOME);
    expect(bash).toBe("Run a command");
    expect(JSON.stringify(f.events)).not.toContain("sk-ant-api03");
    await settle(f);
  });
});

describe("Pi approval controller timeout", () => {
  afterEach(() => vi.useRealTimers());

  it("the 10-minute timeout answers false and withdraws the card", () => {
    vi.useFakeTimers();
    const writes: Record<string, unknown>[] = [];
    const emitted: AgentThreadEvent[] = [];
    let n = 0;
    const control = createPiApprovalControl({ profile: "supervised", threadId: thread.id, homePath: HOME, now, nextEventId: () => `evt_${++n}`, write: frame => { writes.push(frame); }, emit: events => { emitted.push(...events); } });
    expect(control.receive(confirm(NATIVE_ID, "bash", "echo hi"))).toBe(true);
    const requested = emitted.find(e => e.type === "approval.requested");
    if (requested?.type !== "approval.requested") throw new Error("missing card");
    vi.advanceTimersByTime(SUPERVISED_TOOL_APPROVAL_TTL_MS - 1);
    expect(writes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(writes).toEqual([{ type: "extension_ui_response", id: NATIVE_ID, confirmed: false }]);
    expect(emitted.at(-1)).toMatchObject({ type: "approval.resolved", approvalId: requested.approval.approvalId, decision: "cancel" });
    expect(control.submit(requested.approval.approvalId, { decision: "approve", correlationId: requested.approval.correlationId })).toBe(false);
    expect(writes).toHaveLength(1);
    // A redelivered confirm for an id already handled is ignored.
    expect(control.receive(confirm(NATIVE_ID, "bash", "echo hi"))).toBe(true);
    expect(emitted.filter(e => e.type === "approval.requested")).toHaveLength(1);
  });

  it("leaves other extension dialogs to the input control", () => {
    const control = createPiApprovalControl({ profile: "supervised", threadId: thread.id, homePath: HOME, now, nextEventId: () => "evt", write: () => {}, emit: () => {} });
    expect(control.receive({ type: "extension_ui_request", id: NATIVE_ID, method: "confirm", title: "Continue?" })).toBe(false);
    expect(control.receive({ type: "extension_ui_request", id: NATIVE_ID, method: "select", title: "Where?", options: ["a"] })).toBe(false);
    expect(control.receive({ type: "agent_settled" })).toBe(false);
  });
});

describe("Pi permission-gate extension (shipped source)", () => {
  async function loadGate() {
    const files = await createPiOwnedExtension({ permissionGate: true });
    if (!files.gatePath) throw new Error("gate not written");
    const source = await readFile(files.gatePath, "utf8");
    const mod = await import(`${pathToFileURL(files.gatePath).href}?t=${Math.random()}`) as { default: (pi: unknown) => void };
    let handler: ((event: unknown, ctx: unknown) => Promise<unknown>) | undefined;
    mod.default({ on: (name: string, fn: typeof handler) => { if (name === "tool_call") handler = fn; } });
    await files.dispose();
    if (!handler) throw new Error("gate registered no tool_call handler");
    return { handler, source };
  }
  const ctx = (answer: boolean, hasUI = true) => {
    const signal = new AbortController().signal;
    const confirmFn = vi.fn(async () => answer);
    return { ctx: { hasUI, signal, ui: { confirm: confirmFn } }, confirm: confirmFn, signal };
  };

  it("lets reads, questions and routines run without asking", async () => {
    const { handler } = await loadGate();
    for (const toolName of ["read", "ask_user", "matrix_routines"]) {
      const c = ctx(false);
      await expect(handler({ toolName, input: {} }, c.ctx)).resolves.toBeUndefined();
      expect(c.confirm).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["bash", { command: "echo hi" }, "echo hi"],
    ["edit", { path: "a.txt", edits: [] }, "a.txt"],
    ["write", { path: "b.txt", content: "x" }, "b.txt"],
  ] as const)("asks before %s; yes runs it, no blocks it", async (toolName, input, subject) => {
    const { handler } = await loadGate();
    const yes = ctx(true);
    await expect(handler({ toolName, input }, yes.ctx)).resolves.toBeUndefined();
    expect(yes.confirm).toHaveBeenCalledWith("matrix.tool_approval", JSON.stringify({ tool: toolName, subject }), { signal: yes.signal, timeout: SUPERVISED_TOOL_APPROVAL_TTL_MS + 30_000 });
    const no = ctx(false);
    await expect(handler({ toolName, input }, no.ctx)).resolves.toMatchObject({ block: true });
  });

  it("blocks every other tool, and gated tools when no UI is attached, without asking", async () => {
    const { handler } = await loadGate();
    for (const toolName of ["ls", "grep", "codemode", "mcp__x__y", "powershell"]) {
      const c = ctx(true);
      await expect(handler({ toolName, input: {} }, c.ctx)).resolves.toMatchObject({ block: true });
      expect(c.confirm).not.toHaveBeenCalled();
    }
    const headless = ctx(true, false);
    await expect(handler({ toolName: "bash", input: { command: "echo" } }, headless.ctx)).resolves.toMatchObject({ block: true });
    expect(headless.confirm).not.toHaveBeenCalled();
  });

  it("omits an oversized subject instead of truncating it", async () => {
    const { handler } = await loadGate();
    const c = ctx(false);
    await handler({ toolName: "bash", input: { command: "x".repeat(4_001) } }, c.ctx);
    expect(c.confirm).toHaveBeenCalledWith("matrix.tool_approval", JSON.stringify({ tool: "bash" }), expect.anything());
  });
});
