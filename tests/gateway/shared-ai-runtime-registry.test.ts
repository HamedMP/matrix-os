import { describe, expect, it, vi } from "vitest";
import { SharedAiRuntimeRegistry } from "../../packages/gateway/src/collaboration/shared-ai-runtime-registry.js";
import { createSharedScopedClient } from "../../packages/gateway/src/collaboration/shared-scoped-client.js";
const runtime = (suffix: string) => `runtime_${suffix.padStart(32, "0")}`;
describe("shared AI runtime registry", () => {
  it("pins the trusted resolved model before the isolated worker can call the broker", async () => {
    const registry = new SharedAiRuntimeRegistry();
    const client = createSharedScopedClient({ registry,
      scopeId: "10000000-0000-4000-8000-000000000001", chatId: "chat_1", ownerId: "owner_1", actorId: "editor_1", runId: "run_1",
      providerIdentity: { driverKind: "claude_code", instanceId: "claude_shared", accessSourceId: "owner_claude_profile" },
      resolveExecutionModel: async model => model === "opus" ? "claude-opus-5" : null,
      client: { capability: () => { throw new Error("unused"); },
        createRuntime: async () => ({ runtimeHandle: runtime("1"), executionGeneration: "7", state: "running" as const }),
        runChat: async request => {
          expect(request.model).toBe("claude-opus-5");
          expect(registry.authorize({ ...request, action: "inference.messages", modelId: request.model }))
            .toMatchObject({ allowed: true, allowedModelIds: ["claude-opus-5"] });
          return { runtimeHandle: request.runtimeHandle, executionGeneration: request.executionGeneration, text: "Reply" };
        }, stopRuntime: async () => ({}) },
    });
    const state = await client.createRuntime({ scopeHandle: "scope_10000000000040008000000000000001", workload: "chat_ai",
      adapterId: "claude-code", harnessVersion: "test" });
    expect(await client.runChat({ ...state, model: "opus", prompt: "Hi" })).toMatchObject({ text: "Reply" });
    await expect(client.runChat({ ...state, model: "invented", prompt: "Hi" })).rejects.toThrow("execution model");
  });
  it("forwards the exact bound Stop and revokes its broker binding before contacting the worker", async () => {
    const registry = new SharedAiRuntimeRegistry();
    const scopeId = "10000000-0000-4000-8000-000000000001";
    const scopeHandle = `scope_${scopeId.replaceAll("-", "")}`;
    const binding = { ownerType: "personal" as const, ownerId: "owner_1", scopeHandle, chatId: "chat_1", runId: "run_1" };
    const known = { runtimeHandle: runtime("1"), executionGeneration: "7" };
    const stopBoundRuntime = vi.fn(async () => {
      expect(registry.lookup(known)).toBeNull();
      return { ...known, state: "stopped" as const };
    });
    const legacyStop = vi.fn(async () => ({}));
    const client = createSharedScopedClient({ registry, scopeId, chatId: binding.chatId, ownerId: binding.ownerId, actorId: "editor_1", runId: binding.runId,
      providerIdentity: { driverKind: "codex", instanceId: "codex_default" },
      client: { capability: () => { throw new Error("unused"); },
        createRuntime: async () => ({ ...known, state: "running" as const }), runChat: async () => { throw new Error("unused"); },
        stopRuntime: legacyStop, stopBoundRuntime },
    });
    await client.createRuntime({ scopeHandle, binding, workload: "chat_ai", adapterId: "codex", harnessVersion: "test" });
    expect(registry.lookup(known)).not.toBeNull();
    expect(client.stopBoundRuntime).toBeDefined();
    await expect(client.stopBoundRuntime!({ binding: { ...binding, runId: "run_other" }, known })).rejects.toMatchObject({ code: "runtime_unavailable" });
    expect(registry.lookup(known)).not.toBeNull();
    await expect(client.stopBoundRuntime!({ binding, known })).resolves.toEqual({ ...known, state: "stopped" });
    expect(stopBoundRuntime).toHaveBeenCalledExactlyOnceWith({ binding, known });
    expect(legacyStop).not.toHaveBeenCalled();
  });
  it("authorizes only the exact active runtime generation, action, and selected model", () => {
    const registry = new SharedAiRuntimeRegistry({ now: () => new Date("2026-09-10T00:00:00.000Z") });
    registry.bind({
      runtimeHandle: runtime("1"),
      scopeId: "10000000-0000-4000-8000-000000000001",
      chatId: "chat_1",
      ownerId: "owner_1",
      actorId: "editor_1",
      executionGeneration: "7",
      providerIdentity: {
        driverKind: "claude_code",
        instanceId: "claude_shared",
        accessSourceId: "owner_anthropic_key",
      },
    });
    registry.selectModel(runtime("1"), "claude-opus-4-6");
    expect(registry.authorize({
      runtimeHandle: runtime("1"), executionGeneration: "7",
      action: "inference.messages", modelId: "claude-opus-4-6",
    })).toEqual({
      allowed: true,
      accessSourceId: "owner_anthropic_key",
      providerIdentity: { driverKind: "claude_code", instanceId: "claude_shared" },
      allowedModelIds: ["claude-opus-4-6"],
      allowedEgressOrigins: [],
    });
    expect(registry.authorize({
      runtimeHandle: runtime("1"), executionGeneration: "8",
      action: "inference.messages", modelId: "claude-opus-4-6",
    })).toEqual({ allowed: false });
    expect(registry.authorize({
      runtimeHandle: runtime("1"), executionGeneration: "7",
      action: "egress.fetch", url: "https://example.com",
    })).toEqual({ allowed: false });
    registry.release(runtime("1"));
    expect(registry.authorize({
      runtimeHandle: runtime("1"), executionGeneration: "7", action: "inference.messages",
    })).toEqual({ allowed: false });
  });
  it("is bounded and evicts expired entries before rejecting new active work", () => {
    let current = new Date("2026-09-10T00:00:00.000Z");
    const registry = new SharedAiRuntimeRegistry({ now: () => current, capacity: 2, ttlMs: 1_000 });
    const bind = (index: number) => registry.bind({
      runtimeHandle: runtime(String(index)),
      scopeId: "10000000-0000-4000-8000-000000000001",
      chatId: "chat_1",
      ownerId: "owner_1",
      actorId: "editor_1",
      executionGeneration: "7",
      providerIdentity: {
        driverKind: "claude_code",
        instanceId: "claude_shared",
        accessSourceId: "matrix_included",
      },
    });
    bind(1);
    bind(2);
    expect(() => bind(3)).toThrowError("Shared AI runtime registry is at capacity");
    current = new Date("2026-09-10T00:00:02.000Z");
    expect(() => bind(3)).not.toThrow();
    expect(registry.size).toBe(1);
    registry.shutdown();
    expect(registry.size).toBe(0);
  });
  it("revokes every broker binding in one scope or only the departed actor", () => {
    const registry = new SharedAiRuntimeRegistry();
    const bind = (index: number, scopeId: string, actorId: string) => registry.bind({
      runtimeHandle: runtime(String(index)),
      scopeId,
      chatId: `chat_${index}`,
      ownerId: "owner_1",
      actorId,
      executionGeneration: "7",
      providerIdentity: { driverKind: "codex", instanceId: "codex_default" },
    });
    const scopeA = "10000000-0000-4000-8000-000000000001";
    const scopeB = "10000000-0000-4000-8000-000000000002";
    bind(1, scopeA, "actor_1");
    bind(2, scopeA, "actor_2");
    bind(3, scopeB, "actor_1");

    expect(registry.releaseScope(scopeA, "actor_1")).toBe(1);
    expect(registry.lookup({ runtimeHandle: runtime("1"), executionGeneration: "7" })).toBeNull();
    expect(registry.lookup({ runtimeHandle: runtime("2"), executionGeneration: "7" })).not.toBeNull();
    expect(registry.releaseScope(scopeA)).toBe(1);
    expect(registry.size).toBe(1);
  });
  it("authorizes a Codex runtime only for Responses with its exact owner-bound model", () => {
    const registry = new SharedAiRuntimeRegistry();
    registry.bind({
      runtimeHandle: runtime("9"),
      scopeId: "10000000-0000-4000-8000-000000000001",
      chatId: "chat_1",
      ownerId: "owner_1",
      actorId: "editor_1",
      executionGeneration: "7",
      providerIdentity: { driverKind: "codex", instanceId: "codex_default" },
    });
    registry.selectModel(runtime("9"), "gpt-5.6-sol");

    expect(registry.authorize({
      runtimeHandle: runtime("9"),
      executionGeneration: "7",
      action: "inference.responses",
      modelId: "gpt-5.6-sol",
    })).toEqual({
      allowed: true,
      providerIdentity: { driverKind: "codex", instanceId: "codex_default" },
      allowedModelIds: ["gpt-5.6-sol"],
      allowedEgressOrigins: [],
    });
    expect(registry.authorize({
      runtimeHandle: runtime("9"),
      executionGeneration: "7",
      action: "inference.messages",
      modelId: "gpt-5.6-sol",
    })).toEqual({ allowed: false });
    expect(registry.authorize({
      runtimeHandle: runtime("9"),
      executionGeneration: "7",
      action: "inference.responses",
      modelId: "gpt-5.6-terra",
    })).toEqual({ allowed: false });
  });
});
