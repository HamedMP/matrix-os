import type { CanonicalChatModelSelection, CanonicalProviderCatalog } from "@matrix-os/contracts";
import type { AutomaticSwitchRequest } from "../ai-accounts/switch-events.js";
import type { ChatSwitchSourceRun } from "./account-switch-run.js";
import { isPinnedClaudeModel } from "./claude-model-catalog.js";
import { SHARED_CLAUDE_INSTANCES, type ClaudeProfileConsumer } from "./claude-profile-launch.js";
import type { ChatRunAccountProof } from "./run-account-proof.js";

export type ClaudeProfileSwitchPlan = { ok: true; selection: CanonicalChatModelSelection; claudeProfileGeneration: number }
  | { ok: false; reason: string };
const refuse = (reason: string): ClaudeProfileSwitchPlan => ({ ok: false, reason });

/**
 * Same-model Claude -> Claude continuation between two per-account pool instances (ENG-771).
 * Accepted only between distinct proving instances whose bindings name distinct accounts and
 * distinct native sign-ins, on the same authorized model, when the destination profile resolves
 * and rechecks for the pool's exact member. A verified native work seat is proven here; a seat
 * that is only labelled as one is not. Everything else keeps the executor's refusal.
 */
export async function planClaudeProfileSwitch(profiles: ClaudeProfileConsumer, request: AutomaticSwitchRequest,
  source: ChatSwitchSourceRun, catalog: CanonicalProviderCatalog): Promise<ClaudeProfileSwitchPlan> {
  if (request.mode !== "switch") return refuse("same_model_required");
  if (!isPinnedClaudeModel(request.model) || request.model !== source.selection.model) return refuse("model_unavailable");
  // The shared login proves no account isolation: it is never a source or destination here.
  const sourceBinding = await profiles.binding(source.instanceId);
  if (!sourceBinding || sourceBinding.accountRef !== source.accountRef
    || sourceBinding.generation !== source.claudeProfileGeneration) return refuse("source_unverified");

  const instances = catalog.instances.filter((instance) => instance.driverKind === "claude_code"
    && instance.availability === "available" && !SHARED_CLAUDE_INSTANCES.has(instance.id));
  const bound = await Promise.all(instances.map(async (instance) => ({ instance, binding: await profiles.binding(instance.id) })));
  const proving = bound.filter(({ binding }) => binding?.accountRef === request.accountRef);
  if (proving.length !== 1) return refuse(proving.length === 0 ? "no_proving_instance" : "ambiguous_instance");
  const { instance: destination, binding } = proving[0]!;
  if (!binding) return refuse("no_proving_instance");
  if (destination.id === source.instanceId) return refuse("shared_instance");
  if (binding.memberId !== request.memberId || binding.kind !== request.accountKind) return refuse("account_kind_mismatch");
  if (binding.memberId === sourceBinding.memberId || binding.principalFingerprint === sourceBinding.principalFingerprint) {
    return refuse("duplicate_identity");
  }
  const model = destination.models.find((candidate) => candidate.id === request.model && candidate.availability === "available");
  if (!model) return refuse("model_unavailable");
  if (!destination.supports.interactionModes.includes(source.interactionMode)
    || !destination.supports.permissionModes.includes(source.permissionMode)) return refuse("modes_unsupported");

  // The destination must prove itself now: its profile generation, member and native sign-in.
  const proof = await profiles.prove({ instanceId: destination.id, accountRef: binding.accountRef, generation: binding.generation,
    expectedMemberId: request.memberId });
  if (!proof.ok) return refuse(`profile_${proof.reason}`);
  const options = destination.defaultSelection?.options;
  return { ok: true, claudeProfileGeneration: binding.generation,
    selection: { instanceId: destination.id, model: model.id, ...(options?.length ? { options } : {}) } };
}

/** Run admission proves a pool instance's account from its server-issued binding; others keep the Settings proof. */
export function withClaudeProfileAccounts(proof: ChatRunAccountProof, profiles: ClaudeProfileConsumer): ChatRunAccountProof {
  return {
    read: () => proof.read(),
    async proveInstance(instance) {
      if (instance.driverKind === "claude_code" && !SHARED_CLAUDE_INSTANCES.has(instance.id)) {
        const binding = await profiles.binding(instance.id);
        return { accountRef: binding?.accountRef ?? null, claudeProfileGeneration: binding?.generation ?? null };
      }
      return { accountRef: (await proof.read()).accountFor(instance), claudeProfileGeneration: null };
    },
  };
}
