import { resolveManagedPiRoute, MANAGED_PI_INSTANCE_ID, BotRouteError } from "../bots/route-resolver.js";
import { FUNDED_PREVIEW_CHAT_ROUTES, managedModelDisplayName } from "../ai-providers/model-catalog.js";
import {
  isEffectiveBedrockModel,
  MATRIX_BEDROCK_SOURCE_ID,
  type AiProviderSnapshotV3,
  type CanonicalChatSkillDescriptor,
  type CanonicalProviderInstanceDescriptor,
} from "@matrix-os/contracts";

const DEFAULT_MANAGED_CHAT_MODEL_ID = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
const MANAGED_CHAT_SOURCE_IDS = ["matrix_included", "matrix_cloudflare", MATRIX_BEDROCK_SOURCE_ID, ...FUNDED_PREVIEW_CHAT_ROUTES.map(route => route.sourceId)];

/** Project funded readiness from V3; model discovery must never acquire a credential. */
export function managedChatInstances(
  snapshot: AiProviderSnapshotV3 | undefined,
  skills: CanonicalChatSkillDescriptor[],
  now = Date.now(),
): Array<Omit<CanonicalProviderInstanceDescriptor, "catalogRevision">> {
  if (!snapshot) return [];
  return snapshot.instances.flatMap((instance) => {
    const source = snapshot.accessSources.find((entry) => entry.id === instance.accessSourceId);
    if (instance.driverId !== "kernel" || instance.id !== "kernel_matrix_included"
      || source?.id !== "matrix_included" || source.fundingKind !== "matrix_included") return [];
    const fresh = (source.staleAfter === null || Date.parse(source.staleAfter) > now)
      && (instance.readiness.staleAfter === null || Date.parse(instance.readiness.staleAfter) > now);
    const ready = fresh && source.state === "ready" && instance.readiness.state === "ready";
    const eligible = snapshot.models.filter((model) => instance.modelIds.includes(model.id)
      && source.eligibleModelIds.includes(model.id)
      && model.eligibleAccessSourceIds.includes(source.id)
      && model.status !== "unavailable" && model.status !== "retired"
      && !isEffectiveBedrockModel(snapshot, source.id, model.id));
    const policyObserved = fresh && source.checkedAt !== null && Date.parse(source.checkedAt) <= now
      && source.staleAfter !== null;
    const selectable = ready ? eligible : [];
    const discoverable = policyObserved ? eligible : selectable;
    const available = selectable.length > 0;
    const efforts = [...new Set(selectable.flatMap((model) => model.effortControls))];
    const defaultModel = selectable.find((model) => model.id === instance.defaultModelId)?.id;
    const kernelInstance: Omit<CanonicalProviderInstanceDescriptor, "catalogRevision"> = {
      id: instance.id,
      driverKind: "kernel" as const,
      displayName: "Matrix AI",
      connectionLabel: "Matrix AI",
      connectionState: available ? "ready" as const : fresh
        && (source.safeReason === "budget_exceeded" || instance.readiness.safeReason === "budget_exceeded")
        ? "budget_exceeded" as const : fresh
        && (source.safeReason === "credit_reserved" || instance.readiness.safeReason === "credit_reserved")
        ? "credit_reserved" as const : fresh
          && (source.safeReason === "credit_required" || instance.readiness.safeReason === "credit_required")
          ? "credit_required" as const : "unavailable" as const,
      availability: available ? "available" as const : "unavailable" as const,
      workspaceRequirement: "none" as const,
      models: discoverable.map((model) => ({
        id: model.id, displayName: managedModelDisplayName(model.displayName, snapshot.upstreamPreference, false),
        availability: available ? "available" as const : "unavailable" as const,
        capabilities: model.capabilities,
        supportsVision: model.capabilities.includes("vision"),
        supportsToolUse: model.capabilities.includes("tools"),
      })),
      options: efforts.length === 0 ? [] : [{
        id: "effort", label: "Reasoning", kind: "enum" as const, placement: "composer" as const,
        values: efforts.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) })),
      }],
      skills,
      commands: [],
      setupActions: available ? [] : [{ id: "matrix_ai_settings", kind: "open_settings" as const, label: "Agents & providers" }],
      supports: {
        rootChat: true, resume: true, cancellation: true, steering: "none" as const,
        attachments: ["file", "image", "structured_ref"], tools: [], approvals: false,
        userInput: false, worktrees: "none" as const,
        resources: ["file", "folder", "project", "task", "app", "terminal_session"],
        interactionModes: ["default"], permissionModes: ["full_access"],
      },
      ...(available && defaultModel ? { defaultSelection: { instanceId: instance.id, model: defaultModel } } : {}),
    };
    return [kernelInstance];
  });
}

/** Both managed Pi sources use the same Chat permission and workspace policy. */
export const MANAGED_PI_CHAT_SUPPORTS: CanonicalProviderInstanceDescriptor["supports"] = {
  rootChat: true, resume: false, cancellation: true, steering: "same_run", attachments: ["file", "image"], tools: [],
  approvals: true, userInput: false, worktrees: "optional", resources: [], interactionModes: ["default"],
  permissionModes: ["supervised", "full_access"],
};

/** The owned Pi worker has its own identity; old kernel checkpoints remain unchanged. */
export function managedPiChatInstances(snapshot: AiProviderSnapshotV3 | undefined, now = Date.now()): Array<Omit<CanonicalProviderInstanceDescriptor, "catalogRevision">> {
  if (!snapshot) return [];
  const eligible = snapshot.models.filter((model) => {
    if (!model.capabilities.includes("tools")) return false;
    try { resolveManagedPiRoute(snapshot, { instanceId: MANAGED_PI_INSTANCE_ID, model: model.id }, now); return true; }
    catch (error: unknown) { if (error instanceof BotRouteError) return false; throw error; }
  });
  const defaultModel = eligible.find((model) => model.id === DEFAULT_MANAGED_CHAT_MODEL_ID) ?? eligible[0];
  const available = defaultModel !== undefined;
  const sources = snapshot.accessSources.filter(source => MANAGED_CHAT_SOURCE_IDS.includes(source.id)
    && source.fundingKind === "matrix_included"
    && source.checkedAt !== null && Date.parse(source.checkedAt) <= now
    && source.staleAfter !== null && Date.parse(source.staleAfter) > now);
  const discoverable = snapshot.models.filter(model => model.capabilities.includes("tools")
    && model.status !== "unavailable" && model.status !== "retired"
    && sources.some(source => (source.discoverableModelIds ?? source.eligibleModelIds).includes(model.id)
      && model.eligibleAccessSourceIds.includes(source.id) && source.vendor === model.vendor));
  const unavailableModels = discoverable.filter(model => !eligible.some(ready => ready.id === model.id));
  const fundingSources = sources.filter(source => unavailableModels.some(model => (source.discoverableModelIds ?? source.eligibleModelIds).includes(model.id)
    && model.eligibleAccessSourceIds.includes(source.id)));
  const fundingState = fundingSources.some(source => source.safeReason === "budget_exceeded") ? "budget_exceeded" as const
    : fundingSources.some(source => source.safeReason === "credit_reserved") ? "credit_reserved" as const
    : fundingSources.some(source => source.safeReason === "credit_required") ? "credit_required" as const : "unavailable" as const;
  const projectModel = (model: AiProviderSnapshotV3["models"][number], availability: "available" | "unavailable") => {
    const bedrock = model.eligibleAccessSourceIds.some(sourceId => isEffectiveBedrockModel(snapshot, sourceId, model.id));
    const capabilities = bedrock
      ? model.capabilities.filter((capability) => capability !== "vision")
      : model.capabilities;
    return {
      id: model.id,
      displayName: managedModelDisplayName(model.displayName, snapshot.upstreamPreference, bedrock),
      availability,
      capabilities,
      supportsVision: capabilities.includes("vision"),
      supportsToolUse: true,
    } as const;
  };
  return [{
    id: MANAGED_PI_INSTANCE_ID, driverKind: "matrix_pi", displayName: "Matrix AI", connectionLabel: "Matrix AI",
    availability: available ? "available" : "unavailable", connectionState: available ? "ready" : fundingState,
    workspaceRequirement: "project_optional",
    // Keep catalog order stable as health receipts change. Only the exact
    // existing route resolver can make a discovery row executable.
    models: snapshot.models
      .filter(model => eligible.includes(model) || discoverable.includes(model))
      .map(model => projectModel(model, eligible.includes(model) ? "available" : "unavailable")),
    options: [], skills: [], commands: [],
    setupActions: available ? [] : [{ id: "matrix_ai_settings", kind: "open_settings" as const, label: "Agents & providers" }],
    supports: MANAGED_PI_CHAT_SUPPORTS,
    ...(defaultModel ? { defaultSelection: { instanceId: MANAGED_PI_INSTANCE_ID, model: defaultModel.id } } : {}),
  }];
}
