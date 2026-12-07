import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentThreadEvent, AgentThreadSummary, CreateAgentThreadRequest } from "@matrix-os/contracts";
import {
  createAntigravityCodingAgentProvider,
  type AntigravitySpawnFn,
} from "../../packages/gateway/src/coding-agents/antigravity-provider.js";
import type { AntigravityCliProbe, AntigravityProbeResult } from "../../packages/gateway/src/coding-agents/antigravity-cli.js";
import {
  ANTIGRAVITY_COMMAND_REFUSED_NOTICE,
  ANTIGRAVITY_WRITE_REFUSED_NOTICE,
} from "../../packages/gateway/src/coding-agents/antigravity-acp-events.js";
import type { CodingAgentProviderEventBatch } from "../../packages/gateway/src/coding-agents/provider-adapter.js";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";

const principal: RequestPrincipal = { userId: "owner_user", source: "jwt" };
const now = () => new Date("2026-12-07T00:00:00.000Z");
const HOME = "/home/owner";
const BWRAP = "/usr/bin/bwrap";
const AGY = "/opt/matrix/runtime/node/bin/agy";
const NEW_SID = "1ee72f82-f407-4190-a751-d6d9915b6048";
const temps: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const path of temps.splice(0)) await rm(path, { recursive: true, force: true });
});

/** Agent-to-client frames captured from agy 1.5.25 `agy acp` (paths neutralized). */
function fixture(name: string): string[] {
  return readFileSync(join(__dirname, "..", "fixtures", "antigravity", `${name}.ndjson`), "utf8").split("\n").filter(Boolean);
}
const response = (id: number, result: unknown) => JSON.stringify({ jsonrpc: "2.0", id, result });
const failure = (id: number, code: number, message: string) => JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
const INIT = response(1, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } } });
const NEW = response(2, { sessionId: NEW_SID, models: { availableModels: [{ modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" }] } });
const text = (value: string, sid = NEW_SID) => JSON.stringify({ jsonrpc: "2.0", method: "session/update",
  params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } } } });

type Frame = Record<string, unknown> & { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown };

/**
 * A scripted `agy acp` peer: it emits each frame in order, holds a response
 * until the client has sent that request, and holds after its own request
 * until the client has answered it.
 */
function fakeAgy(script: string[], options: { exitOnStdinEnd?: boolean; exitOnKill?: boolean; stderr?: string; exitAfterScript?: boolean } = {}) {
  const calls: Array<{ command: string; args: string[]; cwd: string; env: Record<string, string> }> = [];
  const received: Frame[] = [];
  const kills: NodeJS.Signals[] = [];
  const spawnFn: AntigravitySpawnFn = (command, args, spawnOptions) => {
    calls.push({ command, args, ...spawnOptions });
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const exitListeners: Array<(code: number | null) => void> = [];
    let exited = false;
    let cursor = 0;
    const exit = (code: number | null) => {
      if (exited) return;
      exited = true;
      stdout.emit("end");
      exitListeners.forEach(listener => listener(code));
    };
    const answered = (frame: Frame) => frame.method === undefined || frame.id === undefined
      || received.some(message => message.id === frame.id && message.method === undefined);
    const pump = () => {
      while (!exited && cursor < script.length) {
        // agy's own request stays outstanding until the client answers it.
        if (cursor > 0 && !answered(JSON.parse(script[cursor - 1]!) as Frame)) return;
        const frame = JSON.parse(script[cursor]!) as Frame;
        const isResponse = frame.id !== undefined && frame.method === undefined;
        if (isResponse && !received.some(message => message.id === frame.id && message.method !== undefined)) return;
        stdout.emit("data", Buffer.from(`${script[cursor]}\n`));
        cursor += 1;
      }
      if (!exited && cursor >= script.length && options.exitAfterScript) setTimeout(() => exit(0), 1);
    };
    setTimeout(() => {
      if (options.stderr) stderr.emit("data", Buffer.from(options.stderr));
      pump();
    }, 1);
    return {
      stdin: {
        write(line: string) {
          for (const part of line.split("\n").filter(Boolean)) received.push(JSON.parse(part) as Frame);
          setTimeout(pump, 1);
          return true;
        },
        end() { if (options.exitOnStdinEnd !== false) setTimeout(() => exit(0), 1); },
        on() { return undefined; },
      },
      stdout, stderr,
      once(event: "exit" | "error", listener: never) { if (event === "exit") exitListeners.push(listener); },
      kill(signal: NodeJS.Signals) {
        kills.push(signal);
        if (signal === "SIGKILL" || options.exitOnKill !== false) setTimeout(() => exit(null), 1);
      },
    };
  };
  const requests = () => received.filter(message => message.method !== undefined && message.id !== undefined);
  return { calls, received, requests, kills, spawnFn };
}

function thread(): AgentThreadSummary {
  return { id: "thread_019f8e9c1e8c7bedbd12eda826fd07", providerId: "antigravity", title: "Antigravity run",
    status: "queued", attention: "none", projectId: "repo-main", createdAt: now().toISOString(), updatedAt: now().toISOString() };
}
function request(overrides: Partial<CreateAgentThreadRequest> = {}): CreateAgentThreadRequest {
  return { providerId: "antigravity", prompt: "Inspect the project", projectId: "repo-main", clientRequestId: "req_agy_1",
    model: "antigravity:gemini-4-carbon-low", sandboxMode: "read_only", ...overrides };
}
function ids() { let value = 0; return () => `evt_${++value}_agy`; }

const READY: AntigravityProbeResult = {
  state: "ready", defaultModelId: "antigravity:gemini-4-neon-high", checkedAt: now().toISOString(), staleAfter: now().toISOString(),
  models: [{ id: "antigravity:gemini-4-neon-high", displayName: "Gemini 4 Neon (High)" },
    { id: "antigravity:gemini-4-carbon-low", displayName: "Gemini 4 Carbon (Low)" }],
};

function provider(spawnFn: AntigravitySpawnFn, overrides: Partial<Parameters<typeof createAntigravityCodingAgentProvider>[0]> = {}) {
  const probe = vi.fn<AntigravityCliProbe>(async () => READY);
  const prepareSandbox = vi.fn(async (input: { homePath: string; workspace: string; executable: string }) =>
    ({ ok: true as const, workspace: input.workspace, args: ["--sandboxed", "--", input.executable, "acp"] }));
  const adapter = createAntigravityCodingAgentProvider({
    homePath: HOME, probe, spawnFn, prepareSandbox,
    resolveExecutable: async () => AGY,
    resolveBubblewrap: async () => BWRAP,
    resolveProjectPath: async () => "/work/repo",
    killGraceMs: 20,
    ...overrides,
  });
  return { adapter, probe: (overrides.probe ?? probe) as typeof probe, prepareSandbox };
}

async function start(adapter: ReturnType<typeof provider>["adapter"], overrides: Partial<CreateAgentThreadRequest> = {},
  extra: { signal?: AbortSignal; batches?: CodingAgentProviderEventBatch[] } = {}) {
  const result = await adapter.startThread({ principal, thread: thread(), request: request(overrides), now, nextEventId: ids(),
    ...(extra.signal ? { signal: extra.signal } : {}),
    ...(extra.batches ? { publishEvents: async (batch: CodingAgentProviderEventBatch) => { extra.batches!.push(batch); return true; } } : {}) });
  return Array.isArray(result) ? { events: result } : result;
}
async function resume(adapter: ReturnType<typeof provider>["adapter"], conversationId: string) {
  return adapter.resumeTurn!({
    principal, thread: thread(), resumeState: { conversationId }, signal: new AbortController().signal, now, nextEventId: ids(),
    turn: { turnId: "turn_2", message: "What was the secret word?", model: "antigravity:gemini-4-carbon-low", sandboxMode: "read_only" },
  });
}
const errorOf = (events: AgentThreadEvent[]) => events.find(event => event.type === "thread.error");
const completion = (events: AgentThreadEvent[]) => events.find(event => event.type === "thread.completed");
const assistantText = (events: AgentThreadEvent[]) => events.flatMap(event => event.type === "assistant.text.delta" ? [event.delta] : []).join("|");
const answers = (received: Frame[]) => received.filter(message => message.method === undefined && message.result !== undefined);

describe("Antigravity coding-agent provider (ACP inside bubblewrap)", () => {
  it("runs a turn through the confined ACP server with the selected model and publishes resume state", async () => {
    const fake = fakeAgy(fixture("acp-new-turn"));
    const { adapter, probe, prepareSandbox } = provider(fake.spawnFn);
    const batches: CodingAgentProviderEventBatch[] = [];
    const result = await start(adapter, {}, { batches });

    expect(probe).toHaveBeenCalledWith({ maxAgeMs: 30_000 });
    expect(prepareSandbox).toHaveBeenCalledWith({ homePath: HOME, workspace: "/work/repo", executable: AGY });
    expect(fake.calls).toEqual([{ command: BWRAP, args: ["--sandboxed", "--", AGY, "acp"], cwd: "/work/repo", env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } }]);
    expect(fake.requests().map(({ method, params }) => ({ method, params }))).toEqual([
      { method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } },
      { method: "session/new", params: { cwd: "/work/repo", mcpServers: [] } },
      { method: "session/set_model", params: { sessionId: NEW_SID, modelId: "gemini-4-carbon-low" } },
      { method: "session/prompt", params: { sessionId: NEW_SID, prompt: [{ type: "text", text: "Inspect the project" }] } },
    ]);
    const events = [...batches.flatMap(batch => batch.events), ...result.events];
    expect(assistantText(events)).toBe("OK");
    expect(completion(events)).toMatchObject({ outcome: "completed" });
    expect(errorOf(events)).toBeUndefined();
    expect(result.resumeState).toEqual({ conversationId: JSON.stringify({ v: 1, c: NEW_SID, d: "/work/repo" }) });
    // Resume state is published as soon as the session exists, before any turn output.
    expect(batches.findIndex(batch => batch.resumeState !== undefined))
      .toBeLessThan(batches.findIndex(batch => batch.events.some(event => event.type === "assistant.text.delta")));
    expect(batches.find(batch => batch.tokenUsage)?.tokenUsage).toEqual({ inputTokens: 9280, outputTokens: 5, cachedInputTokens: 0, reasoningOutputTokens: 0 });
    expect(fake.kills).toEqual([]);
  });

  it("refuses agy's shell command, reports the refused edit, and shows only Matrix-authored activity", async () => {
    const fake = fakeAgy(fixture("acp-edit-and-command"));
    const result = await start(provider(fake.spawnFn).adapter);

    expect(answers(fake.received)).toEqual([{ jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "selected", optionId: "deny" } } }]);
    const started = result.events.flatMap(event => event.type === "tool.started" ? [[event.displayName, event.kind]] : []);
    expect(started).toEqual([["Read file", "dynamic_tool"], ["Edit file", "file_change"], ["Run command", "command"]]);
    expect(result.events.flatMap(event => event.type === "tool.completed" ? [event.outcome] : [])).toEqual(["success", "failed", "failed"]);
    expect(assistantText(result.events)).toContain(ANTIGRAVITY_COMMAND_REFUSED_NOTICE);
    expect(assistantText(result.events)).toContain(ANTIGRAVITY_WRITE_REFUSED_NOTICE);
    expect(completion(result.events)).toMatchObject({ outcome: "completed" });
    // The command reaches clients only as the policy-checked Codex command preview on its activity row.
    expect(result.events.find(event => event.type === "tool.started" && event.kind === "command"))
      .toMatchObject({ preview: "ls -la", previewKind: "command" });
    const serialized = JSON.stringify(result.events.map(event => event.type === "tool.started" ? { ...event, preview: undefined } : event));
    for (const raw of ["ls -la", "CommandLine", "read-only file system", "/workspace", "note.txt", "call_", "permission check failed"]) {
      expect(serialized).not.toContain(raw);
    }
  });

  it("resumes the saved ACP session in its saved directory", async () => {
    const fake = fakeAgy(fixture("acp-resume-turn"));
    const result = await resume(provider(fake.spawnFn).adapter, JSON.stringify({ v: 1, c: NEW_SID, d: "/work/saved" }));

    expect(result.outcome).toBe("completed");
    expect(fake.calls[0]!.cwd).toBe("/work/saved");
    expect(fake.requests().map(({ method, params }) => ({ method, params })).slice(1, 3)).toEqual([
      { method: "session/resume", params: { sessionId: NEW_SID, cwd: "/work/saved", mcpServers: [] } },
      { method: "session/set_model", params: { sessionId: NEW_SID, modelId: "gemini-4-carbon-low" } },
    ]);
    expect(assistantText(result.events)).toBe("PAPAYA");
  });

  it("asks for a new chat when agy can no longer resume the session", async () => {
    const fake = fakeAgy([INIT, failure(2, -32603, "Failed to read session /home/owner/.gemini/x; retry")]);
    const result = await resume(provider(fake.spawnFn).adapter, JSON.stringify({ v: 1, c: NEW_SID, d: "/work/repo" }));

    expect(result.outcome).toBe("failed");
    expect(errorOf(result.events)).toMatchObject({ error: { code: "agent_session_unavailable", recoveryActions: ["start_new_session"] } });
    expect(JSON.stringify(result.events)).not.toContain("Failed to read");
    expect(fake.requests().map(message => message.method)).toEqual(["initialize", "session/resume"]);
  });

  it.each([
    ["unparseable state", "{\"v\":2}"],
    ["relative directory", JSON.stringify({ v: 1, c: NEW_SID, d: "work/../repo" })],
    ["invalid session id", JSON.stringify({ v: 1, c: "../escape", d: "/work/repo" })],
  ])("fails a resume with %s without spawning", async (_label, conversationId) => {
    const fake = fakeAgy([INIT]);
    const result = await resume(provider(fake.spawnFn).adapter, conversationId);
    expect(result.outcome).toBe("failed");
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ["signed out", { state: "signed_out" }, "agent_authentication_required"],
    ["not installed", { state: "missing" }, "agent_agent_unavailable"],
    ["unavailable", { state: "unavailable", reason: "timeout" }, "agent_service_failed"],
  ] as const)("refuses to spawn when agy is %s", async (_label, probeResult, code) => {
    const fake = fakeAgy([INIT]);
    const result = await start(provider(fake.spawnFn, { probe: async () => probeResult as AntigravityProbeResult }).adapter);

    expect(fake.calls).toEqual([]);
    expect(errorOf(result.events)).toMatchObject({ error: { code } });
    expect(completion(result.events)).toMatchObject({ outcome: "failed" });
  });

  it("refuses an unlisted model and non-read-only sandboxes without spawning", async () => {
    const fake = fakeAgy([INIT]);
    const { adapter, probe } = provider(fake.spawnFn);

    expect(errorOf((await start(adapter, { model: "antigravity:gemini-3-retired" })).events)).toMatchObject({ error: { code: "agent_model_unavailable" } });
    expect(errorOf((await start(adapter, { model: "openai:gpt-6" })).events)).toMatchObject({ error: { code: "agent_model_unavailable" } });
    probe.mockClear();
    expect(errorOf((await start(adapter, { sandboxMode: "workspace_write" })).events)).toMatchObject({ error: { code: "sandbox_unavailable" } });
    expect(probe).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);
  });

  it("fails closed, never unconfined, when bubblewrap is missing or the workspace cannot be confined", async () => {
    const missing = fakeAgy([INIT]);
    const noBwrap = await start(provider(missing.spawnFn, { resolveBubblewrap: async () => undefined }).adapter);
    expect(missing.calls).toEqual([]);
    expect(errorOf(noBwrap.events)).toMatchObject({ error: { code: "sandbox_unavailable" } });

    const outside = fakeAgy([INIT]);
    const refused = await start(provider(outside.spawnFn, { prepareSandbox: async () => ({ ok: false, reason: "workspace" }) }).adapter);
    expect(outside.calls).toEqual([]);
    expect(errorOf(refused.events)).toMatchObject({ error: { code: "sandbox_unavailable" } });
  });

  it("asks for a project instead of exposing the owner home to an unscoped Chat", async () => {
    const unscoped = fakeAgy([INIT]);
    const result = await start(provider(unscoped.spawnFn, { prepareSandbox: async () => ({ ok: false, reason: "home" }) }).adapter);
    expect(unscoped.calls).toEqual([]);
    expect(errorOf(result.events)).toMatchObject({ error: { code: "project_required", safeMessage: "Open a project to use Antigravity in Chat." } });
  });

  it("launches the real bubblewrap argv with a read-only workspace and a cleared, credential-free environment", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-secret");
    vi.stubEnv("MATRIX_GATEWAY_TOKEN", "matrix-secret");
    const home = await mkdtemp(join(tmpdir(), "agy-provider-home-"));
    temps.push(home);
    const workspace = join(home, "projects", "repo");
    await mkdir(workspace, { recursive: true });
    await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    const agy = join(home, ".local", "bin", "agy");
    await mkdir(join(home, ".local", "bin"), { recursive: true });
    await writeFile(agy, "#!/bin/sh\n");
    await chmod(agy, 0o755);
    const fake = fakeAgy(fixture("acp-new-turn"));
    const adapter = createAntigravityCodingAgentProvider({
      homePath: home, probe: async () => READY, spawnFn: fake.spawnFn, killGraceMs: 20,
      resolveExecutable: async () => agy, resolveBubblewrap: async () => BWRAP, resolveProjectPath: async () => workspace,
    });
    await start(adapter);

    const call = fake.calls[0]!;
    expect(call.command).toBe(BWRAP);
    expect(call.args).toContain("--clearenv");
    expect(call.args.slice(-3)).toEqual(["--", agy, "acp"]);
    expect(call.args.findIndex((arg, index) => arg === "--ro-bind" && call.args[index + 1] === workspace)).toBeGreaterThan(0);
    expect(call.args.flatMap((arg, index) => arg === "--bind" ? [call.args[index + 1]] : [])).toEqual([join(home, ".gemini", "antigravity-cli")]);
    expect(JSON.stringify(call)).not.toMatch(/secret/);
  });

  it.each([
    ["/deploy now", " /deploy now"],
    ["--mode accept-edits", "--mode accept-edits"],
  ])("sends the prompt %j as plain text, never as a slash command", async (prompt, expected) => {
    const fake = fakeAgy(fixture("acp-new-turn"));
    await start(provider(fake.spawnFn).adapter, { prompt });
    expect(fake.requests().find(message => message.method === "session/prompt")?.params)
      .toEqual({ sessionId: NEW_SID, prompt: [{ type: "text", text: expected }] });
  });

  it("refuses oversized or NUL-bearing prompts without spawning", async () => {
    const fake = fakeAgy([INIT]);
    const { adapter } = provider(fake.spawnFn);
    expect(errorOf((await start(adapter, { prompt: "x".repeat(100 * 1024) })).events)).toMatchObject({ error: { code: "agent_invalid_request" } });
    expect(errorOf((await start(adapter, { prompt: "a\u0000b" })).events)).toMatchObject({ error: { code: "agent_invalid_request" } });
    expect(fake.calls).toEqual([]);
  });

  it("kills agy when initialize is not answered by the deadline", async () => {
    const fake = fakeAgy([], { exitOnKill: false, exitOnStdinEnd: false });
    const result = await start(provider(fake.spawnFn, { initTimeoutMs: 20 }).adapter);

    expect(fake.kills).toEqual(["SIGTERM", "SIGKILL"]);
    expect(errorOf(result.events)).toMatchObject({ error: { code: "agent_request_timeout" } });
    expect(completion(result.events)).toMatchObject({ outcome: "failed" });
  });

  it("refuses a model the live session does not offer, and a model agy rejects, without prompting", async () => {
    const unlisted = fakeAgy([INIT, response(2, { sessionId: NEW_SID, models: { availableModels: [{ modelId: "gemini-4-neon-high" }] } })]);
    expect(errorOf((await start(provider(unlisted.spawnFn).adapter)).events)).toMatchObject({ error: { code: "agent_model_unavailable" } });
    expect(unlisted.requests().map(message => message.method)).toEqual(["initialize", "session/new"]);

    const rejected = fakeAgy([INIT, NEW, failure(3, -32602, "Unknown model ID: gemini-4-carbon-low")]);
    const result = await start(provider(rejected.spawnFn).adapter);
    expect(errorOf(result.events)).toMatchObject({ error: { code: "agent_model_unavailable" } });
    expect(JSON.stringify(result.events)).not.toContain("Unknown model");
    expect(rejected.requests().map(message => message.method)).not.toContain("session/prompt");
  });

  it("fails a turn when agy exits before answering the prompt, without forwarding stderr", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = fakeAgy([INIT, NEW, response(3, {}), text("partial")], { exitAfterScript: true, stderr: "panic: secret stderr detail" });
    const result = await start(provider(fake.spawnFn).adapter);

    expect(completion(result.events)).toMatchObject({ outcome: "failed" });
    expect(JSON.stringify(result.events)).not.toContain("secret stderr");
    expect(warn).toHaveBeenCalled();
  });

  it.each([
    ["refusal", "failed"],
    ["max_tokens", "completed"],
  ])("maps stopReason %s to a %s turn", async (stopReason, outcome) => {
    const fake = fakeAgy([INIT, NEW, response(3, {}), text("hi"), response(4, { stopReason })]);
    expect(completion((await start(provider(fake.spawnFn).adapter)).events)).toMatchObject({ outcome });
  });

  it("cancels the ACP session on abort, then stops agy", async () => {
    const fake = fakeAgy([INIT, NEW, response(3, {}), text("working")], { exitOnStdinEnd: false });
    const controller = new AbortController();
    const running = start(provider(fake.spawnFn).adapter, {}, { signal: controller.signal });
    await vi.waitFor(() => expect(fake.requests().map(message => message.method)).toContain("session/prompt"));
    controller.abort();
    const result = await running;

    expect(fake.received).toContainEqual({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: NEW_SID } });
    expect(fake.kills[0]).toBe("SIGTERM");
    expect(completion(result.events)).toMatchObject({ outcome: "aborted" });
  });

  it("stops agy at the hard turn limit", async () => {
    const fake = fakeAgy([INIT, NEW, response(3, {})], { exitOnStdinEnd: false });
    const result = await start(provider(fake.spawnFn, { turnTimeoutMs: 40 }).adapter);
    expect(fake.kills[0]).toBe("SIGTERM");
    expect(errorOf(result.events)).toMatchObject({ error: { code: "agent_execution_timeout" } });
  });
});

const toolUpdate = (status: string, command = "ls", update = "tool_call") => JSON.stringify({ jsonrpc: "2.0", method: "session/update",
  params: { sessionId: NEW_SID, update: { sessionUpdate: update, toolCallId: "call_1", kind: "execute", status, title: command, rawInput: { CommandLine: command } } } });
const PERMISSION = JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "session/request_permission", params: {
  sessionId: NEW_SID, toolCall: { toolCallId: "call_1", kind: "execute", title: "ls", rawInput: { CommandLine: "ls" } },
  options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "always", kind: "allow_always" }, { optionId: "deny", kind: "reject_once" }] } });
const approvalTurn = (...after: string[]) => [INIT, NEW, response(3, {}), toolUpdate("in_progress"), PERMISSION, ...after];
const approvalsIn = (batches: CodingAgentProviderEventBatch[]) =>
  batches.flatMap(batch => batch.events.flatMap(event => event.type === "approval.requested" ? [event.approval] : []));
const resolutionsIn = (batches: CodingAgentProviderEventBatch[]) =>
  batches.flatMap(batch => batch.events.flatMap(event => event.type === "approval.resolved" ? [event.decision] : []));
const permissionAnswers = (received: Frame[]) => answers(received).filter(message => message.id === "p1").map(message => message.result);

describe("Antigravity provider summary", () => {
  it.each([
    [READY, "available", "installed"],
    [{ state: "signed_out" }, "auth_required", "installed"],
    [{ state: "missing" }, "setup_required", "missing"],
    [{ state: "unavailable", reason: "timeout" }, "unavailable", "unknown"],
  ] as const)("maps the shared probe to Chat availability (%j)", async (probeResult, availability, installStatus) => {
    const { adapter } = provider(fakeAgy([]).spawnFn, { probe: async () => probeResult as AntigravityProbeResult });
    expect(await adapter.getSummary!({ principal, now, signal: new AbortController().signal }))
      .toMatchObject({ id: "antigravity", kind: "custom", availability, installStatus });
  });
});

describe("Antigravity approvals in Chat", () => {
  async function decide(adapter: ReturnType<typeof provider>["adapter"], batches: CodingAgentProviderEventBatch[], decision: "approve" | "decline") {
    await vi.waitFor(() => expect(approvalsIn(batches)).toHaveLength(1));
    const approval = approvalsIn(batches)[0]!;
    return adapter.submitApproval!({ principal, thread: thread(), approvalId: approval.approvalId, now, nextEventId: ids(),
      request: { decision, clientRequestId: "req_decide_1", correlationId: approval.correlationId } });
  }

  it("asks the owner before a command runs, then allows it once inside the sandbox", async () => {
    const fake = fakeAgy(approvalTurn(toolUpdate("completed", "ls", "tool_call_update"), text("a.txt b.txt"), response(4, { stopReason: "end_turn" })));
    const { adapter } = provider(fake.spawnFn);
    const batches: CodingAgentProviderEventBatch[] = [];
    const running = start(adapter, {}, { batches });

    const recorded = await decide(adapter, batches, "approve");
    const result = await running;

    expect(approvalsIn(batches)[0]).toMatchObject({ title: "Run command", actionKind: "command", allowedDecisions: ["approve", "decline"] });
    expect(approvalsIn(batches)[0]!.safeDescription).toMatch(/read-only: it can read files but cannot change them/);
    // The card names the command agy asked to run, matching its tool activity's preview.
    expect(approvalsIn(batches)[0]).toMatchObject({ safeDescription: expect.stringContaining("this command: ls "), preview: { body: "ls" } });
    expect(recorded[0]).toMatchObject({ type: "approval.resolved", decision: "approve" });
    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "selected", optionId: "allow" } }]);
    const events = [...batches.flatMap(batch => batch.events), ...result.events];
    expect(events.find(event => event.type === "tool.started")).toMatchObject({ displayName: "Run command", preview: "ls", previewKind: "command" });
    expect(assistantText(events)).toBe("a.txt b.txt");
    expect(completion(events)).toMatchObject({ outcome: "completed" });
  });

  it("refuses the command once when the owner declines", async () => {
    const fake = fakeAgy(approvalTurn(toolUpdate("failed", "ls", "tool_call_update"), text("Not run."), response(4, { stopReason: "end_turn" })));
    const { adapter } = provider(fake.spawnFn);
    const batches: CodingAgentProviderEventBatch[] = [];
    const running = start(adapter, {}, { batches });

    expect((await decide(adapter, batches, "decline"))[0]).toMatchObject({ decision: "decline" });
    const result = await running;
    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
    expect(completion(result.events)).toMatchObject({ outcome: "completed" });
    expect(assistantText([...batches.flatMap(batch => batch.events), ...result.events])).not.toContain("Read-only Chat refused");
  });

  it("refuses and records the approval as cancelled when nobody answers in time", async () => {
    const fake = fakeAgy(approvalTurn(text("Skipped."), response(4, { stopReason: "end_turn" })));
    const { adapter } = provider(fake.spawnFn, { approvalTimeoutMs: 30 });
    const batches: CodingAgentProviderEventBatch[] = [];
    const result = await start(adapter, {}, { batches });

    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
    expect(resolutionsIn(batches)).toEqual(["cancel"]);
    expect(completion(result.events)).toMatchObject({ outcome: "completed" });
    const approval = approvalsIn(batches)[0]!;
    expect(() => adapter.submitApproval!({ principal, thread: thread(), approvalId: approval.approvalId, now, nextEventId: ids(),
      request: { decision: "approve", clientRequestId: "req_late_1", correlationId: approval.correlationId } })).toThrow();
  });

  it("withdraws a pending approval when the turn hits its limit", async () => {
    const fake = fakeAgy(approvalTurn(), { exitOnStdinEnd: false });
    const batches: CodingAgentProviderEventBatch[] = [];
    const result = await start(provider(fake.spawnFn, { turnTimeoutMs: 60 }).adapter, {}, { batches });

    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(resolutionsIn(batches)).toEqual(["cancel"]);
    expect(errorOf(result.events)).toMatchObject({ error: { code: "agent_execution_timeout" } });
  });

  it("withdraws a pending approval when the owner stops the turn", async () => {
    const fake = fakeAgy(approvalTurn(), { exitOnStdinEnd: false });
    const controller = new AbortController();
    const batches: CodingAgentProviderEventBatch[] = [];
    const running = start(provider(fake.spawnFn).adapter, {}, { signal: controller.signal, batches });
    await vi.waitFor(() => expect(approvalsIn(batches)).toHaveLength(1));
    controller.abort();
    const result = await running;

    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(completion(result.events)).toMatchObject({ outcome: "aborted" });
  });

  it("refuses an approval for another thread", async () => {
    const fake = fakeAgy(approvalTurn(text("ok"), response(4, { stopReason: "end_turn" })));
    const { adapter } = provider(fake.spawnFn, { approvalTimeoutMs: 200 });
    const batches: CodingAgentProviderEventBatch[] = [];
    const running = start(adapter, {}, { batches });
    await vi.waitFor(() => expect(approvalsIn(batches)).toHaveLength(1));
    const approval = approvalsIn(batches)[0]!;
    expect(() => adapter.submitApproval!({ principal, thread: { ...thread(), id: "thread_019f8e9c1e8c7bedbd12eda826ffff" }, approvalId: approval.approvalId,
      now, nextEventId: ids(), request: { decision: "approve", clientRequestId: "req_other_1", correlationId: approval.correlationId } })).toThrow();
    await running;
    expect(permissionAnswers(fake.received)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
  });
});
