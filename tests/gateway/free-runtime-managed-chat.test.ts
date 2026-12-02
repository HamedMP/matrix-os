import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MANAGED_WORKERS_AI_MODEL_IDS, type AiProviderReadiness } from "@matrix-os/contracts";
import { AiProviderService } from "../../packages/gateway/src/ai-providers/service.js";
import { managedPiChatInstances } from "../../packages/gateway/src/chat/managed-chat-catalog.js";
import { freeRuntimeModelIds } from "../../packages/platform/src/customer-ordinary-model-policy.js";

// User outcome: a free metal owner's Chat opens on Matrix AI, paid from their
// daily allowance. Fault: the platform entitles free runtimes to a model the
// Gateway catalog has retired, so Matrix AI is never offered, no funded
// credential is requested, and Chat falls back to an unauthenticated harness.
const now = new Date("2026-12-01T08:00:00.000Z");
const fresh: AiProviderReadiness = { state: "ready", checkedAt: now.toISOString(),
  staleAfter: new Date(+now + 30_000).toISOString(), action: "none", safeReason: null };
const globalModels = ["anthropic/claude-sonnet-5", "typesafe/jev", ...MANAGED_WORKERS_AI_MODEL_IDS];

async function freeRuntimeSnapshot(policyIds: string[]) {
  const homePath = await mkdtemp(join(tmpdir(), "free-runtime-managed-chat-"));
  const service = new AiProviderService({ homePath, env: {}, now: () => now, driverInventory: async () => [],
    fundedCredentialProvider: { enabled: true, maxRunMs: 600_000,
      getCredential: async () => { throw new Error("Discovery cannot acquire credentials"); }, invalidate: () => {}, close: () => {} },
    fundedReadinessReader: { read: async () => ({ readiness: fresh, allowedModelIds: policyIds, discoverableModelIds: policyIds }) } });
  try { return await service.getSnapshot(); }
  finally { service.close(); await rm(homePath, { recursive: true, force: true }); }
}

describe("free runtime Matrix AI", () => {
  it("offers Matrix AI on the model the platform entitles a free runtime to", async () => {
    const freeModels = freeRuntimeModelIds(globalModels);
    expect(freeModels).toHaveLength(1);
    const [instance] = managedPiChatInstances(await freeRuntimeSnapshot(freeModels), +now);
    expect(instance).toMatchObject({ availability: "available", connectionState: "ready",
      defaultSelection: { model: freeModels[0] } });
  });
});
