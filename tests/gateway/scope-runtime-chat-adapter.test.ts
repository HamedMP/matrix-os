import { describe, expect, it, vi } from "vitest";
import { createScopeRuntimeChatProviderAdapter } from "../../packages/gateway/src/collaboration/scope-runtime-chat-adapter.js";
import { ScopeRuntimeClientError } from "../../packages/gateway/src/collaboration/scope-runtime-client.js";
const scopeId = "10000000-0000-4000-8000-000000000001";
const runtimeHandle = "runtime_22222222222222222222222222222222";
const sandbox = {
  version: 1 as const,
  scopeHandle: "scope_10000000000040008000000000000001",
  actorId: "user_member",
  worktree: { hostPath: "/home/matrix/home/projects/launch-site", mode: "rw" as const, fingerprint: "a".repeat(64) },
  network: "none" as const,
};
/** The adapter now requires both collaborators; these cases assert other behaviour. */
const noRuntimes = { bind: () => undefined, release: () => undefined };
const noLoss = (): void => undefined;

describe("scope runtime canonical Chat adapter", () => {
  it("runs visible text in the exact fixed-profile generation and stops it", async () => {
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }],
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", text: "Scoped answer" })),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({
      client,
      scopeId,
      executionGeneration: "7",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox,
      runtimes: noRuntimes,
      onLoss: noLoss,
    });
    const events = [];
    for await (const event of adapter.start(runInput())) events.push(event);
    expect(client.createRuntime).toHaveBeenCalledWith({
      scopeHandle: "scope_10000000000040008000000000000001",
      binding: { ownerType: runInput().owner.type, ownerId: runInput().owner.ownerId, scopeHandle: sandbox.scopeHandle,
        chatId: runInput().chatId, runId: runInput().runId },
      workload: "chat_ai",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox,
    });
    expect(client.runChat).toHaveBeenCalledWith({
      runtimeHandle,
      executionGeneration: "7",
      model: "claude-opus-4-6",
      prompt: "Shared prompt",
    });
    expect(events).toMatchObject([
      { type: "state.updated", state: { runtimeHandle, executionGeneration: "7" } },
      { type: "assistant.delta", delta: "Scoped answer" },
      { type: "run.completed", outcome: "completed" },
    ]);
    expect(client.stopRuntime).toHaveBeenCalledWith({ runtimeHandle });
  });
  it("maps the immutable Codex binding to the pinned native adapter and OpenAI result", async () => {
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "codex", harnessVersion: "0.154.0", workloads: ["chat_ai" as const] }],
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", text: "Codex answer" })),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({
      client,
      scopeId,
      executionGeneration: "7",
      adapterId: "codex",
      harnessVersion: "0.154.0",
      sandbox,
      runtimes: noRuntimes,
      onLoss: noLoss,
    });
    const events = [];
    for await (const event of adapter.start({
      ...runInput(),
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
    })) events.push(event);

    expect(adapter.driverKind).toBe("codex");
    expect(client.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      adapterId: "codex",
      harnessVersion: "0.154.0",
    }));
    expect(client.runChat).toHaveBeenCalledWith(expect.objectContaining({ model: "gpt-5.6-sol" }));
    expect(events.at(-1)).toMatchObject({ type: "run.completed", outcome: "completed", provider: "openai" });
  });
  it("fails closed before launch for stale generations and owner-context inputs", async () => {
    const client = {
      capability: () => ({ available: false as const, reason: "supervisor_unavailable" as const }),
      createRuntime: vi.fn(),
      runChat: vi.fn(),
      stopRuntime: vi.fn(),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({
      client,
      scopeId,
      executionGeneration: "7",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      runtimes: noRuntimes,
      onLoss: noLoss,
    });
    const unavailable = [];
    for await (const event of adapter.start(runInput())) unavailable.push(event);
    expect(unavailable).toMatchObject([{ type: "run.completed", outcome: "failed" }]);
    expect(client.createRuntime).not.toHaveBeenCalled();
    const unsafe = [];
    for await (const event of adapter.start({ ...runInput(), executionRoot: "/home/matrix/home" })) unsafe.push(event);
    expect(unsafe).toMatchObject([{ type: "run.completed", outcome: "failed" }]);
    const resumed = [];
    for await (const event of adapter.start({ ...runInput(), resumeState: { private: true } })) resumed.push(event);
    expect(resumed).toMatchObject([{ type: "run.completed", outcome: "failed" }]);
    expect(client.createRuntime).not.toHaveBeenCalled();
  });
  it("coalesces abort and explicit cancellation into one runtime stop", async () => {
    const abortController = new AbortController();
    let finishRun: ((value: { runtimeHandle: string; executionGeneration: string; text: string }) => void) | undefined;
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }],
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(() => new Promise<{ runtimeHandle: string; executionGeneration: string; text: string }>((resolve) => {
        finishRun = resolve;
      })),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({
      client,
      scopeId,
      executionGeneration: "7",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox,
      runtimes: noRuntimes,
      onLoss: noLoss,
    });
    const iterator = adapter.start({ ...runInput(), signal: abortController.signal });
    await expect(iterator.next()).resolves.toMatchObject({ value: { type: "state.updated" } });
    const completion = iterator.next();
    await vi.waitFor(() => expect(client.runChat).toHaveBeenCalled());
    abortController.abort();
    await adapter.cancel?.({
      owner: { type: "personal", ownerId: "owner" },
      chatId: "chat_shared",
      runId: "run_shared",
      state: { runtimeHandle, executionGeneration: "7" },
    });
    finishRun?.({ runtimeHandle, executionGeneration: "7", text: "" });
    await completion;
    await iterator.return?.(undefined);
    expect(client.stopRuntime).toHaveBeenCalledTimes(1);
  });
  it("holds cancellation until a pending launch finishes and its runtime stops", async () => {
    const controller = new AbortController();
    const launch = Promise.withResolvers<{ runtimeHandle: string; executionGeneration: string; state: "running" }>();
    const stop = Promise.withResolvers<void>();
    const client = {
      capability: () => ({ available: true as const, profileId: "scope-runtime-chat-v1", executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }] }),
      createRuntime: vi.fn(() => launch.promise), runChat: vi.fn(), stopRuntime: vi.fn(() => stop.promise),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({ client, scopeId, executionGeneration: "7", adapterId: "claude-code",
      harnessVersion: "2.1.301", sandbox, runtimes: noRuntimes, onLoss: noLoss });
    const input = runInput();
    const iterator = adapter.start({ ...input, signal: controller.signal });
    const first = iterator.next();
    expect(client.createRuntime).toHaveBeenCalledOnce();
    controller.abort();
    let settled = false;
    const cancel = adapter.cancel!({ owner: input.owner, chatId: input.chatId, runId: input.runId })
      .then(() => { settled = true; });
    try {
      await Promise.resolve();
      expect(settled).toBe(false);
      launch.resolve({ runtimeHandle, executionGeneration: "7", state: "running" });
      await vi.waitFor(() => expect(client.stopRuntime).toHaveBeenCalledExactlyOnceWith({ runtimeHandle }));
      expect(settled).toBe(false);
    } finally {
      launch.resolve({ runtimeHandle, executionGeneration: "7", state: "running" });
      stop.resolve();
      await Promise.all([cancel, first]);
      await iterator.return?.(undefined);
    }
    expect(client.runChat).not.toHaveBeenCalled();
  });
  it("retains a late launch handle after its cleanup fails and retries the exact stop", async () => {
    const controller = new AbortController();
    const launch = Promise.withResolvers<{ runtimeHandle: string; executionGeneration: string; state: "running" }>();
    const client = {
      capability: () => ({ available: true as const, profileId: "scope-runtime-chat-v1", executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }] }),
      createRuntime: vi.fn(() => launch.promise), runChat: vi.fn(),
      stopRuntime: vi.fn(async () => { throw new ScopeRuntimeClientError("runtime_unavailable"); }),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({ client, scopeId, executionGeneration: "7", adapterId: "claude-code",
      harnessVersion: "2.1.301", sandbox, runtimes: noRuntimes, onLoss: noLoss });
    const input = runInput();
    const iterator = adapter.start({ ...input, signal: controller.signal });
    const first = iterator.next();
    controller.abort();
    launch.resolve({ runtimeHandle, executionGeneration: "7", state: "running" });
    await first;
    await iterator.return?.(undefined);

    const attempts = client.stopRuntime.mock.calls.length;
    await expect(adapter.cancel?.({ owner: input.owner, chatId: input.chatId, runId: input.runId }))
      .rejects.toMatchObject({ code: "runtime_unavailable" });
    expect(client.stopRuntime.mock.calls).toHaveLength(attempts + 1);
    expect(client.stopRuntime).toHaveBeenLastCalledWith({ runtimeHandle });
  });
  it("keeps sandbox cleanup unconfirmed when the supervisor has no matching runtime", async () => {
    const release = vi.fn();
    const client = {
      capability: () => ({ available: false as const, reason: "supervisor_unavailable" as const }),
      createRuntime: vi.fn(),
      runChat: vi.fn(),
      stopRuntime: vi.fn(async () => { throw new ScopeRuntimeClientError("runtime_not_found"); }),
    };
    const adapter = createScopeRuntimeChatProviderAdapter({
      client,
      scopeId,
      executionGeneration: "7",
      adapterId: "claude-code",
      harnessVersion: "2.1.301",
      sandbox,
      runtimes: { bind: vi.fn(), release },
      onLoss: noLoss,
    });

    await expect(adapter.cancel?.({
      owner: { type: "personal", ownerId: "owner" },
      chatId: "chat_shared",
      runId: "run_shared",
      state: { runtimeHandle, executionGeneration: "7" },
    })).rejects.toMatchObject({ code: "runtime_not_found" });
    expect(release).not.toHaveBeenCalled();
  });
  it("forwards the authoritative sandbox manifest and never launches without one", async () => {
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }],
        sandbox: { policyVersion: 1, policyDigest: "c".repeat(64), workloads: ["chat_ai" as const] },
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", text: "Sandboxed answer" })),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const base = {
      client, scopeId, executionGeneration: "7", adapterId: "claude-code" as const, harnessVersion: "2.1.301",
      runtimes: noRuntimes, onLoss: noLoss,
    };
    const bare = [];
    for await (const event of createScopeRuntimeChatProviderAdapter(base).start(runInput())) bare.push(event);
    expect(bare).toMatchObject([{ type: "run.completed", outcome: "failed", error: { code: "run_unavailable" } }]);
    const foreign = [];
    for await (const event of createScopeRuntimeChatProviderAdapter({
      ...base, sandbox: { ...sandbox, scopeHandle: "scope_20000000000040008000000000000002" },
    }).start(runInput())) foreign.push(event);
    expect(foreign).toMatchObject([{ type: "run.completed", outcome: "failed" }]);
    expect(client.createRuntime).not.toHaveBeenCalled();
    const events = [];
    for await (const event of createScopeRuntimeChatProviderAdapter({ ...base, sandbox }).start(runInput())) events.push(event);
    expect(client.createRuntime).toHaveBeenCalledTimes(1);
    expect(client.createRuntime.mock.calls[0]![0]).toMatchObject({ scopeHandle: sandbox.scopeHandle, workload: "chat_ai", sandbox });
    expect(events.at(-1)).toMatchObject({ type: "run.completed", outcome: "completed" });
  });
});
function runInput() {
  return {
    owner: { type: "personal" as const, ownerId: "owner" },
    chatId: "chat_shared",
    turnId: "turn_shared",
    runId: "run_shared",
    prompt: "Shared prompt",
    parts: [{ type: "text" as const, text: "Shared prompt" }],
    selection: { instanceId: "claude_shared", model: "claude-opus-4-6" },
    interactionMode: "default",
    permissionMode: "supervised",
    signal: new AbortController().signal,
  };
}
