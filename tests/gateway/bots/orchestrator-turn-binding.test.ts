import { describe, it, expect, vi } from "vitest";
import { BotRuntimeRegistry, type ManagedPiRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { resolveOrchestratorTurn } from "../../../packages/gateway/src/funded-ai/orchestrator-turn.js";

const binding: ManagedPiRuntimeBinding = {
  kind: "managed_chat", workspace: { kind: "chat_workspace" },
  ownerId: "owner_a", chatId: "chat_goal", runId: "run_driver",
  runtimeHandle: "runtime_00000000000000000000000000000001", executionGeneration: "4", rootFingerprint: "a".repeat(64),
  route: { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200000, maxOutputTokens: 4096 },
  accessSourceId: "matrix_included", requestClass: "interactive", capabilities: [],
};
const identity = { ownerId: binding.ownerId, machineId: "machine_a", runtimeSlot: "primary" };
const activeDriver = { ...identity, goalId: "goal_a", driverEpoch: 5, chatId: binding.chatId, runId: binding.runId,
  runtimeHandle: binding.runtimeHandle, executionGeneration: binding.executionGeneration };
const turnId = "turn_123";

describe("reserved Matrix AI turn identity", () => {
  it("only returns a turn for a live funded Pi binding and the same fenced goal driver", async () => {
    const registry = new BotRuntimeRegistry();
    registry.bind(binding);
    const read = vi.fn(async () => activeDriver);
    expect(await resolveOrchestratorTurn(registry, identity, binding, turnId, read)).toEqual({ ...activeDriver, turnId });
    expect(await resolveOrchestratorTurn(registry, identity, binding, turnId, async () => null)).toBeNull();
    for (const change of [{ runId: "run_worker" }, { ownerId: "owner_b" }, { chatId: "chat_other" }, { machineId: "machine_b" },
      { runtimeSlot: "preview" }, { executionGeneration: "3" }, { runtimeHandle: "runtime_00000000000000000000000000000002" }]) {
      expect(await resolveOrchestratorTurn(registry, identity, binding, turnId, async () => ({ ...activeDriver, ...change }))).toBeNull();
    }
    expect(await resolveOrchestratorTurn(registry, identity, binding, turnId, async () => {
      registry.release(binding.runtimeHandle);
      return activeDriver;
    })).toBeNull();
  });
});
