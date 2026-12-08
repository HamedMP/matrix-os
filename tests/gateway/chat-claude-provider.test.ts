import { ownerSdkAdapterFixture } from "./owner-sdk-home-test-support.js";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanonicalCliSpawn } from "../../packages/gateway/src/chat/cli-process.js";
import { createMatrixMcpCapabilityRegistry } from "../../packages/gateway/src/chat/matrix-mcp-launch.js";
import type { CustomMcpApprovalClient } from "../../packages/gateway/src/chat/custom-mcp-approval-client.js";

const createClaudeChatProviderAdapter = ownerSdkAdapterFixture();

class FakeStream extends EventEmitter {}

afterEach(() => vi.unstubAllEnvs());

function child(lines: string[], exitCode = 0, stderrLines: string[] = []) {
  const stdout = new FakeStream();
  const stderr = new FakeStream();
  const process = new EventEmitter() as EventEmitter & {
    stdout: FakeStream;
    stderr: FakeStream;
    kill: ReturnType<typeof vi.fn>;
  };
  Object.assign(process, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
  process.stdout = stdout;
  process.stderr = stderr;
  process.kill = vi.fn();
  queueMicrotask(() => {
    for (const line of lines) stdout.emit("data", Buffer.from(`${line}\n`));
    for (const line of stderrLines) stderr.emit("data", Buffer.from(`${line}\n`));
    process.emit("exit", exitCode, null);
  });
  return process;
}

const baseInput = {
  owner: { type: "personal" as const, ownerId: "owner_claude" },
  chatId: "chat_claude",
  turnId: "cturn_claude",
  runId: "run_claude",
  prompt: "inspect it",
  parts: [{ type: "text" as const, text: "inspect it" }],
  selection: {
    instanceId: "claude_code_default",
    model: "claude-sonnet-4-5",
    options: [{ id: "effort", value: "high" }],
  },
  interactionMode: "default",
  permissionMode: "auto_accept_edits",
  executionRoot: "/safe/project",
  signal: new AbortController().signal,
};

describe("Claude canonical Chat Provider adapter", () => {
  it("runs a setup interview without shell, project files, MCP, browser, or a reusable session", async () => {
    const issue = vi.fn();
    const browser = vi.fn();
    const runTurn = vi.fn();
    const spawnFn = vi.fn<CanonicalCliSpawn>(() => child([
      JSON.stringify({ type: "result", subtype: "success", result: "Tell me about this project.", session_id: "setup_ephemeral" }),
    ]));
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home",
      spawnFn,
      resolveCredentialEnv: async () => ({ MATRIX_AUTH_TOKEN: "secret", MATRIX_AGENT_INTEGRATIONS_TOKEN: "old-token" }),
      matrixMcpCapabilityIssuer: { issue } as never,
      nativeSessions: { runTurn } as never,
      sharedBrowser: { openRun: browser } as never,
    });
    const events = [];
    for await (const event of adapter.start({ ...baseInput, interactionMode: "review", permissionMode: "supervised",
      context: { version: 1, requestHash: "a".repeat(64), chats: [], projectSetupDraft: { revision: 1, mode: "interview" } },
    })) events.push(event);
    expect(spawnFn).toHaveBeenCalledOnce();
    expect(issue).not.toHaveBeenCalled();
    expect(runTurn).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
    const [, args, options] = spawnFn.mock.calls[0]!;
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--safe-mode", "--strict-mcp-config", "--no-chrome", "--disable-slash-commands", "--no-session-persistence"]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--disallowedTools") + 1]).toBe("*");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe('{"mcpServers":{}}');
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(args).not.toContain("--resume");
    expect(options.cwd).not.toBe(baseInput.executionRoot);
    expect(existsSync(options.cwd)).toBe(false);
    expect(options.env).not.toHaveProperty("MATRIX_AUTH_TOKEN");
    expect(options.env).not.toHaveProperty("MATRIX_AGENT_INTEGRATIONS_TOKEN");
    expect(events.some(event => event.type === "state.updated")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("does not fail a progressing owner Run after four hours", async () => {
    vi.useFakeTimers();
    try {
      const stdout = new FakeStream();
      const stderr = new FakeStream();
      const process = new EventEmitter() as EventEmitter & {
        stdout: FakeStream;
        stderr: FakeStream;
        kill: ReturnType<typeof vi.fn>;
      };
      Object.assign(process, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
      process.stdout = stdout;
      process.stderr = stderr;
      process.kill = vi.fn(() => queueMicrotask(() => process.emit("exit", null, "SIGTERM")));
      const spawnFn = vi.fn<CanonicalCliSpawn>(() => process);
      const adapter = createClaudeChatProviderAdapter({
        homePath: "/home/matrix/home",
        spawnFn,
        resolveCredentialEnv: async () => ({}),
      });
      const eventsPromise = (async () => {
        const events = [];
        for await (const event of adapter.start(baseInput)) events.push(event);
        return events;
      })();
      await vi.advanceTimersByTimeAsync(0);
      expect(spawnFn).toHaveBeenCalledOnce();
      stdout.emit("data", Buffer.from(`${JSON.stringify({ type: "system", subtype: "init", session_id: "long_session" })}\n`));

      const progress = JSON.stringify({ type: "stream_event", event: {
        type: "content_block_delta", delta: { type: "text_delta", text: "working" },
      } });
      for (let minutes = 15; minutes <= 255; minutes += 15) {
        await vi.advanceTimersByTimeAsync(15 * 60_000);
        stdout.emit("data", Buffer.from(`${progress}\n`));
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(process.kill).not.toHaveBeenCalled();

      stdout.emit("data", Buffer.from(`${JSON.stringify({
        type: "result", subtype: "success", result: "done", session_id: "long_session",
      })}\n`));
      process.emit("exit", 0, null);
      expect((await eventsPromise).at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes the subscription instance to credential resolution on fresh and resumed runs", async () => {
    const resolveCredentialLaunch = vi.fn(async () => ({ env: {} }));
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home",
      spawnFn: vi.fn<CanonicalCliSpawn>(() => child([
        JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "funded_session" }),
      ])),
      resolveCredentialLaunch,
    });
    for await (const _event of adapter.start(baseInput)) { /* Drain the Run. */ }
    expect(resolveCredentialLaunch).toHaveBeenCalledWith({ instanceId: "claude_code_default", runId: baseInput.runId });
    for await (const _event of adapter.resume!({ ...baseInput, runId: "run_owner_resumed",
      resumeState: { sessionId: "funded_session" } })) { /* Drain the resumed owner Run. */ }
    expect(resolveCredentialLaunch).toHaveBeenLastCalledWith({ instanceId: "claude_code_default", runId: "run_owner_resumed" });
  });

  it("registers scoped built-in and Custom MCP tools on fresh and resumed supervised Runs", async () => {
    vi.stubEnv("MATRIX_CLERK_USER_ID", "owner_claude");
    const spawnFn = vi.fn<CanonicalCliSpawn>(() => child([
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "claude_mcp_session" }),
    ]));
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home",
      spawnFn,
      resolveCredentialEnv: async () => ({}),
      matrixMcpCapabilityIssuer: createMatrixMcpCapabilityRegistry({ configuredOwnerId: "owner_claude" }),
    });
    const supervisedInput = { ...baseInput, permissionMode: "supervised" };

    for await (const _event of adapter.start(supervisedInput)) { /* Drain the Run. */ }
    for await (const _event of adapter.resume!({
      ...supervisedInput,
      runId: "run_claude_resumed",
      resumeState: { sessionId: "claude_mcp_session" },
    })) { /* Drain the resumed Run. */ }

    expect(spawnFn).toHaveBeenCalledTimes(2);
    for (const [index, [, args, options]] of spawnFn.mock.calls.entries()) {
      const settingSources = args.indexOf("--setting-sources");
      expect(args[settingSources + 1]).toBe("");
      expect(args).toContain("--strict-mcp-config");
      expect(args.slice(args.indexOf("--permission-mode"), args.indexOf("--permission-mode") + 2))
        .toEqual(["--permission-mode", "default"]);

      const mcpConfigIndexes = args.flatMap((arg: string, offset: number) => arg === "--mcp-config" ? [offset] : []);
      expect(mcpConfigIndexes).toHaveLength(1);
      const config = JSON.parse(args[mcpConfigIndexes[0]! + 1]!) as {
        mcpServers: Record<string, { command: string; args?: string[] }>;
      };
      expect(Object.keys(config.mcpServers)).toEqual(["matrix-integrations"]);
      expect(config.mcpServers["matrix-integrations"]).toEqual({
        command: "/opt/matrix/bin/matrix-integrations-mcp",
        args: ["--require-scoped-capability", "--tool-surface=chat-call", "--harness=claude_code"],
      });
      expect(options.env.MATRIX_AGENT_INTEGRATIONS_TOKEN).toMatch(/^[a-f0-9]{64}$/);

      const settings = JSON.parse(args[args.indexOf("--settings") + 1]!) as {
        sandbox: { enabled: boolean; failIfUnavailable?: boolean };
        permissions: { allow?: string[] };
      };
      expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true });
      expect(settings.permissions.allow?.filter((rule) => rule.startsWith("mcp__"))).toEqual([
        "mcp__matrix-integrations__list_integration_inventory",
        "mcp__matrix-integrations__list_connected_services",
        "mcp__matrix-integrations__describe_service",
        "mcp__matrix-integrations__list_custom_mcp_servers",
        "mcp__matrix-integrations__describe_custom_mcp_server",
        "mcp__matrix-integrations__list_services",
        "mcp__matrix-integrations__search_tools",
        "mcp__matrix-integrations__describe_tool",
        "mcp__matrix-integrations__memory_recall",
        "mcp__matrix-integrations__memory_remember",
      ]);
      expect(args.includes("--resume")).toBe(index === 1);
    }
  });

  it("keeps review Runs on built-in reads and Custom MCP discovery despite full-access selection", async () => {
    const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: baseInput.owner.ownerId });
    const seen: Array<{ args: string[]; token: string }> = [];
    const spawnFn = vi.fn<CanonicalCliSpawn>((_command, args, options) => {
      const token = options.env.MATRIX_AGENT_INTEGRATIONS_TOKEN!;
      seen.push({ args, token });
      expect(registry.resolve(token, "GET", "/api/mcp-servers")).toBe(baseInput.owner.ownerId);
      expect(registry.resolve(token, "POST", "/api/mcp-servers/123e4567-e89b-42d3-a456-426614174000/call"))
        .toBeNull();
      // Plan mode reads memories but can never write one.
      expect(registry.resolve(token, "POST", "/api/memory/recall")).toBe(baseInput.owner.ownerId);
      expect(registry.resolve(token, "POST", "/api/memory/remember")).toBeNull();
      return child([JSON.stringify({ type: "result", subtype: "success", result: "reviewed", session_id: "review_session" })]);
    });
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home", spawnFn, resolveCredentialEnv: async () => ({}),
      matrixMcpCapabilityIssuer: registry,
    });
    const input = { ...baseInput, interactionMode: "review", permissionMode: "full_access" };
    for await (const _event of adapter.start(input)) { /* Drain. */ }
    for await (const _event of adapter.resume!({
      ...input, runId: "review_resumed", resumeState: { sessionId: "review_session" },
    })) { /* Drain. */ }
    expect(seen).toHaveLength(2);
    for (const { args, token } of seen) {
      const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]!);
      expect(config.mcpServers["matrix-integrations"].args).toEqual([
        "--require-scoped-capability", "--tool-surface=chat-discovery", "--harness=claude_code",
      ]);
      expect(args.slice(args.indexOf("--permission-mode"), args.indexOf("--permission-mode") + 2))
        .toEqual(["--permission-mode", "plan"]);
      const settings = JSON.parse(args[args.indexOf("--settings") + 1]!) as {
        permissions: { allow: string[]; deny: string[] };
      };
      expect(settings.permissions.allow).toEqual([
        "mcp__matrix-integrations__list_integration_inventory",
        "mcp__matrix-integrations__list_connected_services",
        "mcp__matrix-integrations__describe_service",
        "mcp__matrix-integrations__list_custom_mcp_servers",
        "mcp__matrix-integrations__describe_custom_mcp_server",
        "mcp__matrix-integrations__list_services",
        "mcp__matrix-integrations__search_tools",
        "mcp__matrix-integrations__describe_tool",
        "mcp__matrix-integrations__memory_recall",
      ]);
      expect(settings.permissions.deny).toEqual(["Edit", "Write", "NotebookEdit"]);
      expect(registry.resolve(token, "GET", "/api/mcp-servers")).toBeNull();
    }
    registry.close();
  });

  it("revokes the scoped bearer after completion and a failed CLI start", async () => {
    const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: baseInput.owner.ownerId });
    const tokens: string[] = [];
    let failStart = false;
    const spawnFn = vi.fn<CanonicalCliSpawn>((_command, _args, options) => {
      const token = options.env.MATRIX_AGENT_INTEGRATIONS_TOKEN!;
      tokens.push(token);
      expect(options.env.MATRIX_AUTH_TOKEN).toBeUndefined();
      expect(options.env.UPGRADE_TOKEN).toBeUndefined();
      expect(options.env.MATRIX_CODE_PROXY_TOKEN).toBeUndefined();
      expect(options.env.AI_RELAY_CONTROL_TOKEN).toBeUndefined();
      expect(registry.resolve(token, "GET", "/api/mcp-servers")).toBe(baseInput.owner.ownerId);
      if (failStart) throw new Error("fixture executable unavailable");
      return child([JSON.stringify({ type: "result", subtype: "success", result: "done" })]);
    });
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home", spawnFn,
      resolveCredentialEnv: async () => ({ MATRIX_AUTH_TOKEN: "machine-secret", UPGRADE_TOKEN: "machine-secret",
        MATRIX_CODE_PROXY_TOKEN: "machine-secret", AI_RELAY_CONTROL_TOKEN: "relay-control" }),
      matrixMcpCapabilityIssuer: registry,
    });

    for await (const _event of adapter.start(baseInput)) { /* Drain completion. */ }
    expect(registry.resolve(tokens[0]!, "GET", "/api/mcp-servers")).toBeNull();
    failStart = true;
    const events = [];
    for await (const event of adapter.start({ ...baseInput, runId: "run_failed" })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", outcome: "failed" });
    expect(registry.resolve(tokens[1]!, "GET", "/api/mcp-servers")).toBeNull();
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it.each([
    { exitCode: null, review: false, clearFails: false, cancelDuringClear: false, cancelDuringRevoke: false },
    { exitCode: 0, review: false, clearFails: false, cancelDuringClear: false, cancelDuringRevoke: false },
    { exitCode: null, review: true, clearFails: false, cancelDuringClear: false, cancelDuringRevoke: false },
    { exitCode: null, review: false, clearFails: true, cancelDuringClear: false, cancelDuringRevoke: false },
    { exitCode: null, review: false, clearFails: false, cancelDuringClear: true, cancelDuringRevoke: false },
    { exitCode: null, review: false, clearFails: true, cancelDuringClear: false, cancelDuringRevoke: true },
  ])("handles Claude steer with code $exitCode (review: $review, clearFails: $clearFails, cancel: $cancelDuringClear/$cancelDuringRevoke)", async ({ exitCode, review, clearFails, cancelDuringClear, cancelDuringRevoke }) => {
    const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: baseInput.owner.ownerId });
    const callPath = "/api/mcp-servers/123e4567-e89b-42d3-a456-426614174000/call";
    const input = review
      ? { ...baseInput, interactionMode: "review", permissionMode: "full_access" }
      : { ...baseInput, permissionMode: "supervised" };
    let firstToken = "";
    let secondToken = "";
    const firstStdout = new FakeStream();
    const firstStderr = new FakeStream();
    const firstProcess = new EventEmitter() as EventEmitter & {
      stdout: FakeStream;
      stderr: FakeStream;
      kill: ReturnType<typeof vi.fn>;
    };
    Object.assign(firstProcess, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
    firstProcess.stdout = firstStdout;
    firstProcess.stderr = firstStderr;
    firstProcess.kill = vi.fn(() => queueMicrotask(() => firstProcess.emit("exit", exitCode, exitCode === null ? "SIGTERM" : null)));
    const spawnFn = vi.fn<CanonicalCliSpawn>()
      .mockImplementationOnce((_command, _args, options) => {
        firstToken = options.env.MATRIX_AGENT_INTEGRATIONS_TOKEN!;
        expect(registry.resolve(firstToken, "GET", "/api/mcp-servers")).toBe(baseInput.owner.ownerId);
        expect(registry.resolve(firstToken, "POST", callPath)).toBe(review ? null : baseInput.owner.ownerId);
        queueMicrotask(() => firstStdout.emit("data", Buffer.from(`${JSON.stringify({
          type: "system",
          subtype: "init",
          session_id: "claude_steer_session",
          model: "claude-sonnet-4-6",
        })}\n`)));
        return firstProcess;
      })
      .mockImplementationOnce((_command, _args, options) => {
        secondToken = options.env.MATRIX_AGENT_INTEGRATIONS_TOKEN!;
        expect(registry.resolve(firstToken, "GET", "/api/mcp-servers")).toBeNull();
        expect(registry.resolve(secondToken, "GET", "/api/mcp-servers")).toBe(baseInput.owner.ownerId);
        expect(registry.resolve(secondToken, "POST", callPath)).toBe(review || clearFails ? null : baseInput.owner.ownerId);
        return child([
          JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "222", session_id: "claude_steer_session" }),
        ]);
      });
    let registration = 0;
    let finishClear!: (value: { generation: number; invalidated: number }) => void;
    let finishRevoke!: (value: boolean) => void;
    const approvalClient = {
      registerRun: vi.fn(async () => ({ generation: ++registration })),
      clearRunApprovals: vi.fn(() => new Promise(resolve => { finishClear = resolve; })),
      revokeRun: vi.fn(() => cancelDuringRevoke
        ? new Promise<boolean>(resolve => { finishRevoke = resolve; }) : Promise.resolve(true)),
    } as unknown as CustomMcpApprovalClient;
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn,
      resolveCredentialEnv: async () => ({}), matrixMcpCapabilityIssuer: registry,
      customMcpApprovalClient: review ? undefined : approvalClient });
    const events: unknown[] = [];
    const runPromise = (async () => {
      for await (const event of adapter.start(input)) events.push(event);
    })();
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "state.updated" })));

    await adapter.steer!({
      owner: baseInput.owner,
      chatId: baseInput.chatId,
      runId: baseInput.runId,
      turnId: baseInput.turnId,
      clientRequestId: "req_claude_steer",
      prompt: "Reply 222",
      parts: [{ type: "text", text: "Reply 222" }],
    });
    if (!review) {
      await vi.waitFor(() => expect(approvalClient.clearRunApprovals).toHaveBeenCalledWith(baseInput.runId, 1));
      expect(spawnFn).toHaveBeenCalledTimes(1);
      if (cancelDuringClear) {
        await adapter.cancel!({ owner: baseInput.owner, chatId: baseInput.chatId, runId: baseInput.runId });
        expect(approvalClient.revokeRun).toHaveBeenCalledOnce();
        finishClear({ generation: 2, invalidated: 0 });
        await runPromise;
        expect(spawnFn).toHaveBeenCalledTimes(1);
        expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "aborted" });
        expect(registry.resolve(firstToken, "POST", callPath)).toBeNull();
        return;
      }
      finishClear({ generation: clearFails ? 1 : 2, invalidated: 0 });
      if (cancelDuringRevoke) {
        await vi.waitFor(() => expect(approvalClient.revokeRun).toHaveBeenCalledOnce());
        await adapter.cancel!({ owner: baseInput.owner, chatId: baseInput.chatId, runId: baseInput.runId });
        finishRevoke(true);
        await runPromise;
        expect(spawnFn).toHaveBeenCalledTimes(1);
        expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "aborted" });
        return;
      }
    }
    await runPromise;

    expect(firstProcess.kill).toHaveBeenCalled();
    expect(spawnFn).toHaveBeenCalledTimes(2);
    expect(spawnFn.mock.calls[1]?.[1]).toEqual(expect.arrayContaining([
      "--resume", "claude_steer_session", "--input-format", "stream-json",
    ]));
    expect(events).toContainEqual({ type: "assistant.delta", delta: "222" });
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
    expect(secondToken).not.toBe(firstToken);
    expect(registry.resolve(firstToken, "GET", "/api/mcp-servers")).toBeNull();
    expect(registry.resolve(secondToken, "GET", "/api/mcp-servers")).toBeNull();
    if (!review) {
      expect(approvalClient.registerRun).toHaveBeenCalledTimes(clearFails ? 1 : 2);
      expect(approvalClient.revokeRun).toHaveBeenCalledTimes(1);
    }
  });

  it("terminally revokes a steered approval lease when the event consumer closes before clear settles", async () => {
    const firstStdout = new FakeStream();
    const firstProcess = new EventEmitter() as EventEmitter & { stdout: FakeStream; stderr: FakeStream; kill: ReturnType<typeof vi.fn> };
    Object.assign(firstProcess, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
    firstProcess.stdout = firstStdout;
    firstProcess.stderr = new FakeStream();
    firstProcess.kill = vi.fn(() => queueMicrotask(() => firstProcess.emit("exit", null, "SIGTERM")));
    const spawnFn = vi.fn<CanonicalCliSpawn>(() => {
      queueMicrotask(() => firstStdout.emit("data", Buffer.from(`${JSON.stringify({
        type: "system", subtype: "init", session_id: "claude_close_session", model: "claude-sonnet-4-6",
      })}\n`)));
      return firstProcess;
    });
    let finishClear!: (value: { generation: number; invalidated: number }) => void;
    const approvalClient = {
      registerRun: vi.fn(async () => ({ generation: 1 })),
      clearRunApprovals: vi.fn(() => new Promise(resolve => { finishClear = resolve; })),
      revokeRun: vi.fn(async () => true),
    } as unknown as CustomMcpApprovalClient;
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn,
      resolveCredentialEnv: async () => ({}),
      matrixMcpCapabilityIssuer: createMatrixMcpCapabilityRegistry({ configuredOwnerId: baseInput.owner.ownerId }),
      customMcpApprovalClient: approvalClient });
    const iterator = adapter.start({ ...baseInput, permissionMode: "supervised" });
    for await (const event of iterator) {
      if (event.type !== "state.updated") continue;
      await adapter.steer!({ owner: baseInput.owner, chatId: baseInput.chatId, runId: baseInput.runId,
        turnId: baseInput.turnId, clientRequestId: "req_close", prompt: "continue",
        parts: [{ type: "text", text: "continue" }] });
      break;
    }
    await vi.waitFor(() => expect(approvalClient.clearRunApprovals).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(approvalClient.revokeRun).toHaveBeenCalledOnce());
    finishClear({ generation: 2, invalidated: 0 });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(spawnFn).toHaveBeenCalledOnce();
  });

  it("runs the selected model, effort, permission and streams native deltas", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "claude_session",
        model: "claude-sonnet-4-6",
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hello " } } }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "world" } } }),
      JSON.stringify({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" } } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "hello world", session_id: "claude_session" }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });

    const events = [];
    for await (const event of adapter.start(baseInput)) events.push(event);

    const [command, args, options] = spawnFn.mock.calls[0]!;
    expect(command).toBe("claude");
    expect(args).toEqual(expect.arrayContaining([
      "--model", "claude-sonnet-4-5",
      "--effort", "high",
      "--permission-mode", "acceptEdits",
      "--output-format", "stream-json",
      "--include-partial-messages",
    ]));
    expect(options).toMatchObject({ cwd: "/safe/project" });
    expect(events).toEqual([
      {
        type: "state.updated",
        state: { sessionId: "claude_session", model: "claude-sonnet-4-6" },
      },
      { type: "assistant.delta", delta: "hello world" },
      { type: "run.completed", outcome: "completed" },
    ]);
  });

  it("projects Claude tool activity and safe published process text through the provider-neutral seam in shared Chat", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "claude_activity_session",
        model: "claude-sonnet-4-6",
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "thinking",
            thinking: "Inspecting the manifest before building.",
          },
        },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool_build",
            name: "Bash",
            input: {
              command: "pnpm build",
              cwd: "/home/matrix/home/apps/flappy-bird",
              headers: { Authorization: "Bearer secret-value" },
            },
          },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 1 } }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Built the app in ~/apps/flappy-bird." } } }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Built the app in ~/apps/flappy-bird.",
        session_id: "claude_activity_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start({ ...baseInput, sharedScopeId: "shared_projection_fixture" })) events.push(event);

    expect(events).toEqual(expect.arrayContaining([
      {
        type: "agent.activity",
        activityId: "reasoning_0",
        kind: "reasoning",
        label: "Thinking",
        status: "running",
      },
      {
        type: "agent.activity",
        activityId: "tool_build",
        kind: "command",
        label: "Run command",
        status: "running",
        preview: "pnpm build",
        previewKind: "command",
        detail: "Working directory: ~/apps/flappy-bird",
      },
      expect.objectContaining({
        type: "agent.activity",
        activityId: "tool_build",
        status: "completed",
      }),
    ]));
    expect(JSON.stringify(events)).not.toMatch(/secret-value|Authorization|\/home\/matrix\/home|Inspecting the manifest/);
  });

  it("drops a completed tool preview that is unsafe for canonical Chat instead of failing the Run", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "tool_database_check", name: "Bash", input: {} },
        },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify({ command: "psql postgresql://example.invalid/database" }),
          },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "completed after the database check",
        session_id: "claude_unsafe_preview_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toContainEqual({
      type: "agent.activity",
      activityId: "tool_database_check",
      kind: "command",
      label: "Run command",
      status: "completed",
    });
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
    expect(JSON.stringify(events)).not.toContain("postgresql://");
  });

  it("uses unique activity ids when Claude restarts content block indexes", async () => {
    const thinkingBlock = [
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      }),
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_stop", index: 0 },
      }),
    ];
    const spawnFn = vi.fn(() => child([
      ...thinkingBlock,
      ...thinkingBlock,
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "done",
        session_id: "claude_restarted_indexes",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events.filter((event) => event.type === "agent.activity")).toEqual([
      expect.objectContaining({ activityId: "reasoning_0", status: "running" }),
      expect.objectContaining({ activityId: "reasoning_0", status: "completed" }),
      expect.objectContaining({ activityId: "reasoning_1", status: "running" }),
      expect.objectContaining({ activityId: "reasoning_1", status: "completed" }),
    ]);
  });

  it("keeps official Claude text blocks and completed command detail in provider order in shared Chat", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "claude_timeline_session",
        model: "claude-sonnet-4-6",
      }),
      JSON.stringify({ type: "stream_event", event: { type: "message_start" } }),
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_start", index: 0, content_block: { type: "text" } },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "I’ll inspect the project first." },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "tool_build", name: "Bash", input: {} },
        },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 1,
          delta: { type: "input_json_delta", partial_json: "{\"command\":\"pnpm build\",\"cwd\":\"/home/matrix/home/apps/flappy-bird\"}" },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 1 } }),
      JSON.stringify({ type: "stream_event", event: { type: "message_start" } }),
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_start", index: 0, content_block: { type: "text" } },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "The build is ready in /home/matrix/home/apps/flappy-bird." },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "The build is ready in /home/matrix/home/apps/flappy-bird.",
        session_id: "claude_timeline_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start({ ...baseInput, sharedScopeId: "shared_projection_fixture" })) events.push(event);

    expect(events).toEqual([
      {
        type: "state.updated",
        state: { sessionId: "claude_timeline_session", model: "claude-sonnet-4-6" },
      },
      {
        type: "assistant.delta",
        messageId: "claude_text_0",
        delta: "I’ll inspect the project first.",
      },
      {
        type: "agent.activity",
        activityId: "tool_build",
        kind: "command",
        label: "Run command",
        status: "running",
      },
      {
        type: "agent.activity",
        activityId: "tool_build",
        kind: "command",
        label: "Run command",
        status: "completed",
        preview: "pnpm build",
        previewKind: "command",
        detail: "Working directory: ~/apps/flappy-bird",
      },
      {
        type: "assistant.delta",
        messageId: "claude_text_1",
        delta: "The build is ready in ",
      },
      {
        type: "assistant.delta",
        messageId: "claude_text_1",
        delta: "~/apps/flappy-bird.",
      },
      { type: "run.completed", outcome: "completed" },
    ]);
  });

  it("preserves harmless JSX closers, prose separators, and owner-visible absolute paths", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Renders <App />; compare vite.config.ts / tsconfig.json; inspect /private/secret/file.",
        session_id: "claude_path_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toContainEqual({
      type: "assistant.delta",
      delta: "Renders <App />; compare vite.config.ts / tsconfig.json; inspect /private/secret/file.",
    });
  });

  it("redacts unrelated absolute paths while preserving harmless syntax in shared Chat", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Renders <App />; compare vite.config.ts / tsconfig.json; inspect /private/secret/file.",
        session_id: "claude_shared_path_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start({ ...baseInput, sharedScopeId: "shared_projection_fixture" })) events.push(event);

    expect(events).toContainEqual({
      type: "assistant.delta",
      delta: "Renders <App />; compare vite.config.ts / tsconfig.json; inspect [redacted path]",
    });
  });

  it("coalesces a healthy long Claude text stream instead of failing on total event count", async () => {
    const deltas = Array.from({ length: 600 }, () => JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } },
    }));
    const spawnFn = vi.fn(() => child([
      ...deltas,
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "x".repeat(600),
        session_id: "claude_long_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events.filter((event) => event.type === "assistant.delta")
      .map((event) => event.type === "assistant.delta" ? event.delta : "")
      .join("")).toBe("x".repeat(600));
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("accepts a healthy long Claude stream beyond the legacy one-megabyte total cap", async () => {
    const progressLines = Array.from({ length: 540 }, (_, index) => JSON.stringify({
      type: "user",
      tool_use_result: {
        sequence: index,
        content: "x".repeat(2_000),
      },
    }));
    const spawnFn = vi.fn(() => child([
      ...progressLines,
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "completed after a long healthy stream",
        session_id: "claude_long_stream_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("discards an oversized Claude tool-input fragment without failing the Run", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "tool_large_input", name: "Bash", input: {} },
        },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: "x".repeat(20_000) },
        },
      }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "completed after ignoring oversized tool input",
        session_id: "claude_large_tool_input_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.activity",
      activityId: "tool_large_input",
      status: "completed",
    }));
    expect(events.at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  });

  it("executes with the owner Claude credential environment", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "authenticated", session_id: "claude_session" }),
    ]));
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home",
      spawnFn,
      resolveCredentialEnv: vi.fn(async () => ({
        PATH: "/credential/bin",
        ANTHROPIC_API_KEY: "owner-key",
        MATRIX_AUTH_TOKEN: "machine-secret", UPGRADE_TOKEN: "machine-secret",
        MATRIX_CODE_PROXY_TOKEN: "machine-secret", AI_RELAY_CONTROL_TOKEN: "relay-control",
      })),
    });

    for await (const _event of adapter.start(baseInput)) {
      // Drain the bounded native event stream.
    }

    expect(spawnFn.mock.calls[0]![2].env).toMatchObject({
      ANTHROPIC_API_KEY: "owner-key",
      HOME: "/home/matrix/home",
      MATRIX_HOME: "/home/matrix/home",
    });
    for (const name of ["MATRIX_AUTH_TOKEN", "UPGRADE_TOKEN", "MATRIX_CODE_PROXY_TOKEN", "AI_RELAY_CONTROL_TOKEN"]) {
      expect(spawnFn.mock.calls[0]![2].env[name]).toBeUndefined();
    }
  });

  it("uses a fully sanitized replacement environment when no credentials or scoped capability are returned", async () => {
    vi.stubEnv("UPGRADE_TOKEN", "host-secret");
    vi.stubEnv("MATRIX_CODE_PROXY_TOKEN", "host-secret");
    try {
      const spawnFn = vi.fn<CanonicalCliSpawn>(() => {
        return child([JSON.stringify({ type: "result", subtype: "success", result: "done" })]);
      });
      const adapter = createClaudeChatProviderAdapter({ homePath: "/safe/home", spawnFn,
        resolveCredentialEnv: async () => undefined, matrixMcpCapabilityIssuer: { issue: () => null } });
      for await (const _event of adapter.start(baseInput)) { /* Drain. */ }
      expect(spawnFn).toHaveBeenCalledOnce();
      const env = spawnFn.mock.calls[0]![2].env;
      expect(env.UPGRADE_TOKEN).toBeUndefined();
      expect(env.MATRIX_CODE_PROXY_TOKEN).toBeUndefined();
      expect(env.PATH).toContain(process.env.PATH);
    } finally { vi.unstubAllEnvs(); }
  });

  it("honors an injected trusted credential resolver and its shorter run deadline", async () => {
    const stdout = new FakeStream();
    const stderr = new FakeStream();
    const process = new EventEmitter() as EventEmitter & {
      stdout: FakeStream;
      stderr: FakeStream;
      kill: ReturnType<typeof vi.fn>;
    };
    Object.assign(process, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
  process.stdout = stdout;
    process.stderr = stderr;
    process.kill = vi.fn(() => queueMicrotask(() => process.emit("exit", null, "SIGTERM")));
    const spawnFn = vi.fn(() => process);
    const adapter = createClaudeChatProviderAdapter({
      homePath: "/home/matrix/home",
      spawnFn,
      timeoutMs: 60_000,
      resolveCredentialLaunch: vi.fn(async () => ({
        env: {
          ANTHROPIC_API_KEY: `sk-matrix-funded-credential_123.${"A".repeat(43)}`,
          ANTHROPIC_BASE_URL: "https://relay.matrix-os.com",
        },
        fundedRunTimeoutMs: 10,
      })),
    });

    const events = [];
    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(spawnFn.mock.calls[0]![2].env).toMatchObject({
      ANTHROPIC_API_KEY: expect.stringMatching(/^sk-matrix-funded-/),
      ANTHROPIC_BASE_URL: "https://relay.matrix-os.com",
    });
    expect(process.kill).toHaveBeenCalledWith("SIGTERM");
    expect(events.at(-1)).toEqual({
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "run_failed",
        safeMessage: "The agent timed out. Check progress before trying again.",
        retryable: false,
        recoveryActions: [],
      },
    });
  });

  it("resumes the persisted Claude session and maps full access explicitly", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "resumed", session_id: "claude_session" }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];
    for await (const event of adapter.resume!({
      ...baseInput,
      permissionMode: "full_access",
      resumeState: { sessionId: "claude_session" },
    })) events.push(event);

    const args = spawnFn.mock.calls[0]![1];
    expect(args).toEqual(expect.arrayContaining([
      "--resume", "claude_session",
      "--permission-mode", "bypassPermissions",
    ]));
    expect(events).toEqual([
      { type: "assistant.delta", delta: "resumed" },
      { type: "run.completed", outcome: "completed" },
    ]);
  });

  it("fails closed when Claude exits without a result event", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "claude_session",
        model: "claude-sonnet-4-6",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events.at(-1)).toEqual({
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "run_failed",
        safeMessage: "Invalid agent response. Try again.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    });
  });

  it("classifies an unsupported Claude model without exposing Provider output", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "error",
        is_error: true,
        result: "API Error: model claude-retired is not available for /home/matrix/private/token.txt",
        session_id: "claude_session",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events.at(-1)).toEqual({
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "model_unavailable",
        safeMessage: "Model unavailable. Choose another model.",
        retryable: false,
        recoveryActions: ["select_provider"],
      },
    });
    expect(JSON.stringify(events)).not.toMatch(/claude-retired|private|token\.txt/);
  });

  it("turns a Claude authentication failure into a safe setup action", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "error",
        is_error: true,
        result: "Authentication failed: invalid API key sk-ant-secret-value. Please run /login.",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "provider_unavailable",
        safeMessage: "Sign-in required. Reconnect in Agents & providers on this computer.",
        retryable: false,
        recoveryActions: ["open_setup_terminal", "select_provider"],
      },
    }]);
    expect(JSON.stringify(events)).not.toContain("sk-ant-secret-value");
  });

  it("classifies a Claude permission failure without presenting it as a connection failure", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "error",
        is_error: true,
        result: "Permission denied while using Bash in /safe/project/private.sh",
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "authorization_failed",
        safeMessage: "Permission denied. Review access settings.",
        retryable: false,
        recoveryActions: ["open_setup_terminal"],
      },
    }]);
    expect(JSON.stringify(events)).not.toContain("private.sh");
  });

  it("offers setup when the Claude executable cannot start", async () => {
    const spawnFn = vi.fn(() => {
      throw new Error("spawn /private/bin/claude ENOENT with ANTHROPIC_API_KEY=secret");
    });
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "provider_unavailable",
        safeMessage: "Agent unavailable. Install or reconnect in Agents & providers.",
        retryable: false,
        recoveryActions: ["open_setup_terminal"],
      },
    }]);
    expect(JSON.stringify(events)).not.toMatch(/private|ANTHROPIC|secret/);
  });

  it("classifies malformed Claude stream output as a safe protocol failure", async () => {
    const spawnFn = vi.fn(() => child(["{malformed provider payload with /private/path"]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "run_failed",
        safeMessage: "Invalid agent response. Try again.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    }]);
    expect(JSON.stringify(events)).not.toMatch(/malformed|private/);
  });

  it("uses bounded Claude stderr as private evidence for an authentication category", async () => {
    const spawnFn = vi.fn(() => child([], 1, [
      `Authentication required. Run /login. secret=${"x".repeat(16_000)}`,
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "provider_unavailable",
        safeMessage: "Sign-in required. Reconnect in Agents & providers on this computer.",
        retryable: false,
        recoveryActions: ["open_setup_terminal", "select_provider"],
      },
    }]);
    expect(JSON.stringify(events)).not.toMatch(/Authentication required|secret|xxxx/);
  });

  it("handles Claude success-subtype error results as an opaque safe failure", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: true,
        total_cost_usd: 0,
        modelUsage: {},
      }),
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "run_failed",
        safeMessage: "Claude reported a failure before completing this Run. Try again, or open Claude setup if it continues.",
        retryable: true,
        recoveryActions: ["retry", "open_setup_terminal"],
      },
    }]);
  });

  it("keeps an unclassified Claude process exit generic and safe", async () => {
    const spawnFn = vi.fn(() => child([], 17, [
      "Unexpected provider detail at /private/runtime with credential=secret-value",
    ]));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([{
      type: "run.completed",
      outcome: "failed",
      error: {
        code: "run_failed",
        safeMessage: "Claude could not complete this Run. Check its connection and retry.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    }]);
    expect(JSON.stringify(events)).not.toMatch(/private|credential|secret-value/);
  });

  it("preserves cancellation as aborted without a failure reason", async () => {
    const controller = new AbortController();
    const stdout = new FakeStream();
    const stderr = new FakeStream();
    const process = new EventEmitter() as EventEmitter & {
      stdout: FakeStream;
      stderr: FakeStream;
      kill: ReturnType<typeof vi.fn>;
    };
    Object.assign(process, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
  process.stdout = stdout;
    process.stderr = stderr;
    process.kill = vi.fn(() => queueMicrotask(() => process.emit("exit", null, "SIGTERM")));
    const spawnFn = vi.fn(() => {
      queueMicrotask(() => controller.abort());
      return process;
    });
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start({ ...baseInput, signal: controller.signal })) events.push(event);

    expect(process.kill).toHaveBeenCalledWith("SIGTERM");
    expect(events).toEqual([{ type: "run.completed", outcome: "aborted" }]);
  });

  it("keeps the native Claude session checkpoint when a running turn is cancelled", async () => {
    const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: baseInput.owner.ownerId });
    const controller = new AbortController();
    const stdout = new FakeStream();
    const stderr = new FakeStream();
    const process = new EventEmitter() as EventEmitter & {
      stdout: FakeStream;
      stderr: FakeStream;
      kill: ReturnType<typeof vi.fn>;
    };
    Object.assign(process, { stdin: { write: (_chunk: string, callback?: (error?: Error | null) => void) => { callback?.(); return true; } } });
  process.stdout = stdout;
    process.stderr = stderr;
    process.kill = vi.fn(() => queueMicrotask(() => process.emit("exit", null, "SIGTERM")));
    const spawnFn = vi.fn(() => process);
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn,
      resolveCredentialEnv: async () => ({}), matrixMcpCapabilityIssuer: registry });
    const iterator = adapter.start({ ...baseInput, signal: controller.signal })[Symbol.asyncIterator]();
    const stateEvent = iterator.next();
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledOnce());
    const token = spawnFn.mock.calls[0]?.[2].env.MATRIX_AGENT_INTEGRATIONS_TOKEN;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(registry.resolve(token!, "GET", "/api/mcp-servers")).toBe(baseInput.owner.ownerId);
    stdout.emit("data", Buffer.from(`${JSON.stringify({
      type: "system",
      session_id: "claude_cancel_session",
    })}\n`));

    await expect(stateEvent).resolves.toEqual({
      done: false,
      value: {
        type: "state.updated",
        state: { sessionId: "claude_cancel_session" },
      },
    });
    controller.abort();
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "run.completed", outcome: "aborted" },
    });
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
    expect(process.kill).toHaveBeenCalledWith("SIGTERM");
    expect(registry.resolve(token!, "GET", "/api/mcp-servers")).toBeNull();
  });

  it("trusts a successful result event even when Claude exits non-zero afterward", async () => {
    const spawnFn = vi.fn(() => child([
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "completed before exit",
        session_id: "claude_session",
      }),
    ], 1));
    const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
    const events = [];

    for await (const event of adapter.start(baseInput)) events.push(event);

    expect(events).toEqual([
      {
        type: "state.updated",
        state: { sessionId: "claude_session" },
      },
      { type: "assistant.delta", delta: "completed before exit" },
      { type: "run.completed", outcome: "completed" },
    ]);
  });
});

it("answers Claude AskUserQuestion on the same running stdin connection", async () => {
  const stdout = new FakeStream(); const stderr = new FakeStream(); const process = new EventEmitter();
  const frames: Record<string, unknown>[] = [];
  const send = (frame: unknown) => stdout.emit("data", Buffer.from(`${JSON.stringify(frame)}\n`));
  const child = Object.assign(process, { stdout, stderr, kill: vi.fn(), stdin: {
    write(frame: string, callback?: (error?: Error | null) => void) {
      const parsed = JSON.parse(frame); frames.push(parsed); callback?.();
      queueMicrotask(() => {
        if (parsed.type === "user") send({ type: "control_request", request_id: "native_question", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Color?", header: "Color", options: [{ label: "Blue", description: "Ocean" }, { label: "Red", description: "Fire" }] }] } } });
        else if (parsed.type === "control_response") { send({ type: "result", subtype: "success", result: "Blue selected" }); }
      });
      return true;
    },
    end() { queueMicrotask(() => process.emit("exit", 0, null)); },
  } });
  const spawnFn = vi.fn(() => child);
  const adapter = createClaudeChatProviderAdapter({ homePath: "/safe/home", spawnFn, resolveCredentialEnv: async () => ({}) });
  const stream = adapter.start(baseInput);
  const requested = (await stream.next()).value;
  expect(requested).toMatchObject({ type: "input.requested", requestId: "native_question", questions: [{ questionId: "q0" }] });
  await expect(adapter.submitInput!({ owner: { type: "personal", ownerId: "wrong" }, chatId: baseInput.chatId, runId: baseInput.runId, requestId: "native_question", clientRequestId: "req_answer", structuredAnswers: { q0: ["Blue"] } })).rejects.toThrow();
  await adapter.submitInput!({ owner: baseInput.owner, chatId: baseInput.chatId, runId: baseInput.runId, requestId: "native_question", clientRequestId: "req_answer", structuredAnswers: { q0: ["Blue"] } });
  const events = []; for await (const event of stream) events.push(event);
  expect(events).toContainEqual(expect.objectContaining({ type: "input.resolved", reason: "answered" }));
  expect(events).toContainEqual({ type: "assistant.delta", delta: "Blue selected" });
  expect(spawnFn).toHaveBeenCalledOnce();
  expect(frames.filter(frame => frame.type === "user")).toHaveLength(1);
  expect(spawnFn.mock.calls[0]?.[1]).not.toContain(baseInput.prompt);
});

it("retains safe command preview and relative cwd detail in private Chat activity", async () => {
  const spawnFn = vi.fn<CanonicalCliSpawn>(() => child([
    JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 0,
      content_block: { type: "tool_use", id: "tool_safe_command", name: "Bash",
        input: { command: "pnpm build", cwd: "/home/matrix/home/apps/demo" } } } }),
    JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "safe_preview_session" }),
  ]));
  const adapter = createClaudeChatProviderAdapter({ homePath: "/home/matrix/home", spawnFn });
  const events = [];
  for await (const event of adapter.start(baseInput)) events.push(event);
  const activities = events.filter(event => event.type === "agent.activity");
  expect(activities).toHaveLength(2);
  for (const activity of activities) {
    expect(activity).toMatchObject({ preview: "pnpm build", previewKind: "command" });
    expect(activity).toHaveProperty("detail", "Working directory: ~/apps/demo");
  }
  expect(JSON.stringify(activities)).not.toContain("/home/matrix/home");
});
