import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  AntigravityAcpError,
  createAntigravityAcpClient,
  type AntigravityPermissionPolicy,
} from "../../packages/gateway/src/coding-agents/antigravity-acp.js";
import { createAntigravityAcpNormalizer } from "../../packages/gateway/src/coding-agents/antigravity-acp-events.js";
import { createAntigravityApprovalBroker } from "../../packages/gateway/src/coding-agents/antigravity-approvals.js";

const SID = "69055a28-70c4-4049-aeae-06db9f929db7";
/** Shapes captured from agy 1.5.25 `agy acp` (paths neutralized). */
const PERMISSION = {
  jsonrpc: "2.0", id: 1, method: "session/request_permission",
  params: {
    sessionId: SID,
    toolCall: { sessionUpdate: "tool_call", toolCallId: "call_11339891103795787398", name: "run_command",
      args: { CommandLine: "ls -la" }, status: "pending", kind: "execute", title: "ls -la", rawInput: { CommandLine: "ls -la" } },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
  },
};

function peer(options: { policy?: AntigravityPermissionPolicy; requestTimeoutMs?: number; maxPendingRequests?: number } = {}) {
  const written: Array<Record<string, unknown>> = [];
  const updates: unknown[] = [];
  const failures: AntigravityAcpError[] = [];
  const client = createAntigravityAcpClient({
    write: line => {
      expect(line.endsWith("\n")).toBe(true);
      written.push(JSON.parse(line) as Record<string, unknown>);
    },
    permissionPolicy: options.policy ?? (async () => "reject_once"),
    onUpdate: update => updates.push(update),
    onFatal: error => failures.push(error),
    ...(options.requestTimeoutMs ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.maxPendingRequests ? { maxPendingRequests: options.maxPendingRequests } : {}),
  });
  const send = (message: unknown) => client.receive(Buffer.from(`${JSON.stringify(message)}\n`));
  return { client, written, updates, failures, send };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const Session = z.object({ sessionId: z.string() });

describe("Antigravity ACP client", () => {
  it("correlates a request with its response and validates the result", async () => {
    const { client, written, send } = peer();
    const result = client.request("session/new", { cwd: "/workspace", mcpServers: [] }, Session);
    expect(written).toEqual([{ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/workspace", mcpServers: [] } }]);
    send({ jsonrpc: "2.0", id: 1, result: { sessionId: SID, models: { availableModels: [] } } });
    await expect(result).resolves.toEqual({ sessionId: SID });
  });

  it("rejects a result that does not match its schema, and a remote error without its text", async () => {
    const { client, send } = peer();
    const invalid = client.request("session/new", {}, Session);
    send({ jsonrpc: "2.0", id: 1, result: { session: 1 } });
    await expect(invalid).rejects.toMatchObject({ kind: "protocol" });

    const remote = client.request("session/set_model", { sessionId: SID, modelId: "x" }, z.object({}));
    send({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Unknown model ID: x" } });
    const error = await remote.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AntigravityAcpError);
    expect(error).toMatchObject({ kind: "remote", code: -32602 });
    expect(String((error as Error).message)).not.toContain("Unknown model");
  });

  it("reassembles frames split across chunks and fails closed on a frame over 1 MiB", async () => {
    const { client, failures } = peer();
    const result = client.request("initialize", {}, z.object({ protocolVersion: z.literal(1) }));
    const frame = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    client.receive(Buffer.from(frame.slice(0, 10)));
    client.receive(Buffer.from(`${frame.slice(10)}\n`));
    await expect(result).resolves.toEqual({ protocolVersion: 1 });

    const pending = client.request("session/prompt", {}, z.object({}));
    client.receive(Buffer.alloc(1024 * 1024 + 1, 0x61));
    await expect(pending).rejects.toMatchObject({ kind: "protocol" });
    expect(failures).toHaveLength(1);
  });

  it.each([
    ["invalid JSON", "{not json"],
    ["a response for an unknown request", JSON.stringify({ jsonrpc: "2.0", id: 99, result: {} })],
    ["a non-JSON-RPC message", JSON.stringify({ hello: "world" })],
  ])("treats %s as a fatal protocol error", async (_label, line) => {
    const { client, failures } = peer();
    const pending = client.request("initialize", {}, z.object({}));
    client.receive(Buffer.from(`${line}\n`));
    await expect(pending).rejects.toMatchObject({ kind: "protocol" });
    expect(failures.map(failure => failure.kind)).toEqual(["protocol"]);
  });

  it("times out a request and caps pending requests", async () => {
    const { client } = peer({ requestTimeoutMs: 10, maxPendingRequests: 2 });
    const first = client.request("a", {}, z.object({}));
    const second = client.request("b", {}, z.object({}), { timeoutMs: 60_000 });
    await expect(client.request("c", {}, z.object({}))).rejects.toMatchObject({ kind: "capacity" });
    await expect(first).rejects.toMatchObject({ kind: "timeout" });
    client.close();
    await expect(second).rejects.toMatchObject({ kind: "closed" });
    expect(client.pendingCount).toBe(0);
  });

  it("answers a permission request with the policy's reject option and reports it", async () => {
    const policy = vi.fn<AntigravityPermissionPolicy>(async () => "reject_once");
    const { written, send } = peer({ policy });
    send(PERMISSION);
    await flush();

    expect(policy).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SID, toolCallId: "call_11339891103795787398", kind: "execute", allowOnce: true }), expect.any(AbortSignal));
    expect(written).toEqual([{ jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "selected", optionId: "deny" } } }]);
  });

  it("passes only a bounded command line string from the tool call to the policy", async () => {
    const seen: Array<string | undefined> = [];
    const policy: AntigravityPermissionPolicy = async (request) => { seen.push(request.commandLine); return "reject_once"; };
    const { send } = peer({ policy });
    const withInput = (id: number, rawInput: unknown) => ({ ...PERMISSION, id, params: { ...PERMISSION.params, toolCall: { ...PERMISSION.params.toolCall, rawInput } } });
    send(PERMISSION);
    send(withInput(2, { CommandLine: { nested: "ls" } }));
    send(withInput(3, { CommandLine: "x".repeat(5_000) }));
    send(withInput(4, "ls -la"));
    await flush();

    expect(seen).toEqual(["ls -la", undefined, undefined, undefined]);
  });

  it("only ever selects a once-option, and cancels when the policy's choice is not offered or the policy throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const allow = peer({ policy: async () => "allow_once" });
    allow.send({ ...PERMISSION, params: { ...PERMISSION.params, options: [{ optionId: "always", kind: "allow_always" }, { optionId: "deny", kind: "reject_once" }] } });
    await flush();
    expect(allow.written).toEqual([{ jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "cancelled" } } }]);

    // A standing rejection would silence every later approval card, so it is never chosen either.
    const askedWithoutOnce = vi.fn<AntigravityPermissionPolicy>(async () => "reject_once");
    const reject = peer({ policy: askedWithoutOnce });
    reject.send({ ...PERMISSION, params: { ...PERMISSION.params, options: [{ optionId: "always", kind: "allow_always" }, { optionId: "never", kind: "reject_always" }] } });
    await flush();
    expect(askedWithoutOnce).toHaveBeenCalledWith(expect.objectContaining({ allowOnce: false }), expect.any(AbortSignal));
    expect(reject.written).toEqual([{ jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "cancelled" } } }]);

    const broken = peer({ policy: async () => { throw new Error("router down"); } });
    broken.send(PERMISSION);
    await flush();
    expect(broken.written).toEqual([{ jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "selected", optionId: "deny" } } }]);
    warn.mockRestore();
  });

  it("cancels an undecided permission when the session is cancelled", async () => {
    let seen: AbortSignal | undefined;
    const { client, written, send } = peer({ policy: (_request, signal) => { seen = signal; return new Promise(() => undefined); } });
    send(PERMISSION);
    await flush();
    client.cancel(SID);
    await flush();

    expect(seen?.aborted).toBe(true);
    expect(written).toEqual([
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: SID } },
      { jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "cancelled" } } },
    ]);
  });

  it.each(["fs/read_text_file", "fs/write_text_file", "terminal/create", "unknown/method"])(
    "refuses the agent-initiated %s request, because those capabilities are advertised false",
    async (method) => {
      const { written, send } = peer();
      send({ jsonrpc: "2.0", id: 7, method, params: { sessionId: SID, path: "/etc/passwd" } });
      await flush();
      expect(written).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found" } }]);
    },
  );

  it("rejects a malformed permission request without asking the policy", async () => {
    const policy = vi.fn<AntigravityPermissionPolicy>(async () => "allow_once");
    const { written, send } = peer({ policy });
    send({ ...PERMISSION, params: { sessionId: SID, toolCall: {}, options: [] } });
    await flush();
    expect(policy).not.toHaveBeenCalled();
    expect(written).toEqual([{ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }]);
  });

  it("delivers validated session updates and bounds ignored notifications", async () => {
    const { send, updates, failures } = peer();
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update: { text: "no kind" } } });
    expect(updates).toEqual([{ sessionId: SID, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } }]);
    // The malformed update above counts too: 256 ignored notifications are tolerated, the 257th is not.
    for (let index = 0; index < 255; index += 1) send({ jsonrpc: "2.0", method: "agy/telemetry", params: {} });
    expect(failures).toEqual([]);
    send({ jsonrpc: "2.0", method: "agy/telemetry", params: {} });
    expect(failures.map(failure => failure.kind)).toEqual(["protocol"]);
  });

  it("rejects every pending request when the process exits, and refuses later requests", async () => {
    const { client } = peer();
    const pending = client.request("session/prompt", {}, z.object({}), { timeoutMs: 60_000 });
    client.close(new AntigravityAcpError("closed", "Antigravity exited"));
    await expect(pending).rejects.toMatchObject({ kind: "closed" });
    await expect(client.request("session/new", {}, z.object({}))).rejects.toMatchObject({ kind: "closed" });
  });

  it("rejects the request when the write to agy fails", async () => {
    const client = createAntigravityAcpClient({
      write: () => { throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" }); },
      permissionPolicy: async () => "reject_once", onUpdate: () => undefined, onFatal: () => undefined,
    });
    await expect(client.request("initialize", {}, z.object({}))).rejects.toMatchObject({ kind: "closed" });
    expect(client.pendingCount).toBe(0);
  });
});


// Fault: a normal command such as `ls ./tmp/cache` passed the command-preview
// filter but failed the stricter contract preview schema, and the throw escaped
// agy's stdout listener into the gateway's uncaught-exception handler.
const previewClock = { now: () => new Date("2026-12-07T12:00:00.000Z"), nextEventId: (() => { let n = 0; return () => `evt_${++n}`; })() };

describe("Antigravity command previews the contract rejects", () => {
  it("shows the tool without a preview instead of throwing", () => {
    const normalizer = createAntigravityAcpNormalizer({ threadId: "thread_1", scope: "turn_1", ...previewClock });
    const pushed = normalizer.push({ sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", kind: "execute",
      rawInput: { CommandLine: "ls ./tmp/cache" } } as never);
    const started = pushed.events.find(event => event.type === "tool.started");
    expect(started).toBeDefined();
    expect(started).not.toHaveProperty("preview");
  });

  it("falls back to the generic command card instead of throwing", () => {
    const broker = createAntigravityApprovalBroker({ ttlMs: 60_000 });
    const emitted: unknown[] = [];
    void broker.request({ threadId: "thread_1", kind: "execute", allowOnce: true, commandLine: "ls ./tmp/cache",
      signal: new AbortController().signal, emit: events => emitted.push(...events), ...previewClock } as never);
    const card = (emitted[0] as { approval: { safeDescription: string; preview?: unknown } }).approval;
    expect(card.preview).toBeUndefined();
    expect(card.safeDescription).toMatch(/^Antigravity wants to run a command\./);
  });
});

describe("Antigravity ACP stream listener", () => {
  it("fails the turn, never the process, when handling a frame throws", () => {
    const failures: AntigravityAcpError[] = [];
    const client = createAntigravityAcpClient({
      write: vi.fn(), permissionPolicy: async () => "reject_once",
      onUpdate: () => { throw new TypeError("normalizer bug"); },
      onFatal: error => failures.push(error),
    });
    const frame = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk" } } };
    expect(() => client.receive(Buffer.from(`${JSON.stringify(frame)}\n`))).not.toThrow();
    expect(failures).toHaveLength(1);
  });
});
