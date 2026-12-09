import { MATRIX_PI_OPENAI_API_INSTANCE_ID, MATRIX_OPENAI_API_INSTANCE_ID, matrixOpenAiSelectionBinding, isMatrixOpenAiChatRoute, isMatrixOpenAiBotRoute } from "@matrix-os/contracts";
import { canonicalProviderModelCanBeSelected, canonicalProviderAvailabilityReasonLabel, canonicalProviderFundingState, isLegacyMatrixSdkProvider, isChatgptPlanBotRoute, isChatgptPlanChatRoute, isMatrixAnthropicChatRoute, isMatrixAnthropicBotRoute, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, MATRIX_ANTHROPIC_API_INSTANCE_ID, sameMatrixAnthropicSelectionBinding, MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, sameChatgptPlanSelectionBinding } from "@matrix-os/contracts";
import { chatHarnessLabel } from "./chat/project-conversations.js";
import type {
  CanonicalChatRun,
  CanonicalProviderCatalog,
  CanonicalProviderDriverKind,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderOptionDescriptor,
  AiProviderLocalObservation,
} from "@matrix-os/contracts";

export interface CanonicalProviderChoice {
  instanceId: string;
  driverKind: CanonicalProviderDriverKind;
  harnessLabel: string;
  connectionLabel?: string;
  modelId: string;
  modelLabel: string;
  interactionMode: string;
  interactionModes: string[];
  permissionMode: string;
  permissionModes: string[];
  options: CanonicalProviderOptionDescriptor[];
  selectedOptions: Array<{ id: string; value: string | boolean }>;
  supportsFileAttachments: boolean;
  supportsCompanyDriveContext?: boolean;
}

const MANAGED_GLM_MODEL_ID = "cloudflare:@cf/zai-org/glm-5.3-flash";

function isManagedGlmInstance(instance: CanonicalProviderInstanceDescriptor): boolean {
  return instance.connectionLabel === "Matrix AI"
    && instance.models.some((model) => (
      model.id === MANAGED_GLM_MODEL_ID && model.availability === "available"
    ));
}

export function orderCanonicalProviderInstancesForDefault(
  instances: readonly CanonicalProviderInstanceDescriptor[],
): CanonicalProviderInstanceDescriptor[] {
  return instances
    .map((instance, index) => ({ instance, index }))
    .sort((left, right) => {
      const managedPiPriority = Number(right.instance.driverKind === "matrix_pi" && right.instance.id !== MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID && right.instance.availability === "available")
        - Number(left.instance.driverKind === "matrix_pi" && left.instance.id !== MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID && left.instance.availability === "available");
      const priority = Number(isManagedGlmInstance(right.instance))
        - Number(isManagedGlmInstance(left.instance));
      return managedPiPriority || priority || left.index - right.index;
    })
    .map(({ instance }) => instance);
}

function defaultOptionValue(
  option: CanonicalProviderOptionDescriptor,
): string | boolean | undefined {
  if (option.defaultValue !== undefined) return option.defaultValue;
  if (option.kind === "boolean") return false;
  return option.values?.[0]?.value;
}

function selectedOptionsFor(
  instance: CanonicalProviderInstanceDescriptor,
  modelId: string,
): CanonicalProviderChoice["selectedOptions"] {
  const defaults = instance.defaultSelection?.model === modelId
    ? instance.defaultSelection.options ?? []
    : [];
  return instance.options.flatMap((descriptor) => {
    const selected = defaults.find((option) => option.id === descriptor.id)?.value;
    const value = selected ?? defaultOptionValue(descriptor);
    return value === undefined ? [] : [{ id: descriptor.id, value }];
  });
}

/** Personal source execution is qualified by the current catalog, never saved labels. */
export function canonicalChatSubscriptionSelectionMatches(
  instance: CanonicalProviderInstanceDescriptor | undefined,
  options?: CanonicalProviderChoice["selectedOptions"],
): boolean {
  if (instance?.id === MATRIX_PI_OPENAI_API_INSTANCE_ID || instance?.id === MATRIX_OPENAI_API_INSTANCE_ID) {
    const selected = matrixOpenAiSelectionBinding(options), current = matrixOpenAiSelectionBinding(instance.defaultSelection?.options);
    return (isMatrixOpenAiChatRoute({ instanceId: instance.id, driverKind: instance.driverKind }) || isMatrixOpenAiBotRoute({ instanceId: instance.id, driverKind: instance.driverKind }))
      && instance.defaultSelection?.instanceId === instance.id && !!selected && !!current
      && selected.connectionRevision === current.connectionRevision && selected.credentialGeneration === current.credentialGeneration
      && instance.options.length === 3 && options?.every(option => instance.options.some(descriptor => descriptor.id === option.id
        && descriptor.kind === "enum" && descriptor.values?.some(value => value.value === option.value))) === true;
  }
  if (instance?.id === MATRIX_PI_ANTHROPIC_API_INSTANCE_ID || instance?.id === MATRIX_ANTHROPIC_API_INSTANCE_ID) {
    return (isMatrixAnthropicChatRoute({ instanceId: instance.id, driverKind: instance.driverKind }) || isMatrixAnthropicBotRoute({ instanceId: instance.id, driverKind: instance.driverKind }))
      && instance.defaultSelection?.instanceId === instance.id
      && sameMatrixAnthropicSelectionBinding(options, instance.defaultSelection.options)
      && instance.options.length === 2
      && options?.every(option => instance.options.some(descriptor => descriptor.id === option.id && descriptor.kind === "enum" && descriptor.values?.some(value => value.value === option.value))) === true;
  }
  if (instance?.id !== MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID) return true;
  return isChatgptPlanChatRoute({ instanceId: instance.id, driverKind: instance.driverKind })
    && instance.supports.rootChat
    && instance.defaultSelection?.instanceId === instance.id
    && sameChatgptPlanSelectionBinding(options, instance.defaultSelection.options)
    && instance.options.length === 2
    && options?.every(option => instance.options.some(descriptor => descriptor.id === option.id
      && descriptor.kind === "enum" && descriptor.values?.some(value => value.value === option.value))) === true;
}

/** Personal subscription is an explicit source choice, never an automatic default. */
export function canonicalProviderChoiceCanBeDefault(choice: { instanceId: string }): boolean {
  return choice.instanceId !== MATRIX_PI_OPENAI_API_INSTANCE_ID && choice.instanceId !== MATRIX_OPENAI_API_INSTANCE_ID && choice.instanceId !== MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID && choice.instanceId !== MATRIX_PI_ANTHROPIC_API_INSTANCE_ID && choice.instanceId !== MATRIX_ANTHROPIC_API_INSTANCE_ID;
}

/** `now` is the caller's display clock (useLocalObservationExpiry), so a memoizing render recomputes on expiry. */
export function canonicalProviderAvailabilityLabel(instance: CanonicalProviderInstanceDescriptor, now: number = Date.now()): string {
  if (isLegacyMatrixSdkProvider(instance)) return "Unavailable";
  const label = canonicalProviderAvailabilityReasonLabel(instance);
  return label === "Available" && (instance.driverKind === "codex" || instance.localObservation !== undefined)
    ? codexLocalObservationLabel(instance.localObservation, now) : label;
}

/** Preserve a bound route while reporting why it cannot execute. */
export function canonicalProviderUnavailableSelectionLabel(instance?: CanonicalProviderInstanceDescriptor | null, modelId?: string): string {
  if (!instance || isLegacyMatrixSdkProvider(instance) || !instance.models.some(model => model.id === modelId)) return "Unavailable";
  if (instance.observationState === "checking") return "Checking Codex access…";
  const fundingState = canonicalProviderFundingState(instance);
  if (fundingState === "credit_reserved") return "Credit reserved";
  if (fundingState === "budget_exceeded") return "Monthly budget reached";
  return "Unavailable";
}

export function codexLocalObservationLabel(observation?: AiProviderLocalObservation, now: number = Date.now()): string {
  // OpenCode's free models need no sign-in: nothing to verify, and no funding claim.
  if (observation?.state === "not_required") return "Free · no sign-in needed";
  const checkedAt = observation?.checkedAt ? Date.parse(observation.checkedAt) : NaN;
  const staleAfter = observation?.staleAfter ? Date.parse(observation.staleAfter) : NaN;
  if (!Number.isFinite(checkedAt) || !Number.isFinite(staleAfter)
    || checkedAt > now || staleAfter <= checkedAt) return "Access not verified";
  if (staleAfter <= now) return observation?.state === "present_unverified"
    ? "Local login last found; access not verified" : "Access not verified";
  if (observation?.state === "present_unverified") return "Local login found; access not verified";
  if (observation?.state === "absent") return "Local login missing";
  return "Access not verified";
}

/** The harness name the model picker shows for a provider instance. */
export function canonicalProviderInstanceHarnessLabel(instance: Pick<CanonicalProviderInstanceDescriptor, "id" | "driverKind" | "displayName">): string {
  const route = { instanceId: instance.id, driverKind: instance.driverKind };
  const managedExecution = instance.driverKind === "matrix_pi" && instance.id === "matrix_pi_default";
  if (managedExecution || isChatgptPlanChatRoute(route) || isMatrixOpenAiChatRoute(route) || isMatrixOpenAiBotRoute(route)
    || isMatrixAnthropicChatRoute(route) || isMatrixAnthropicBotRoute(route)) return "Matrix AI";
  return isChatgptPlanBotRoute(route) ? "ChatGPT subscription" : instance.displayName;
}

/** Names the harness that ran a Chat Run: the picker's name, else the bound harness name. */
export function canonicalChatRunHarnessLabel(
  run: Pick<CanonicalChatRun, "instanceId" | "driverKind">,
  catalog: CanonicalProviderCatalog | null | undefined,
): string | undefined {
  const instance = catalog?.instances.find((candidate) => candidate.id === run.instanceId);
  return instance ? canonicalProviderInstanceHarnessLabel(instance) : chatHarnessLabel(run.driverKind);
}

/** Bot configuration stays runnable-only; Chat may opt into managed model intent. */
export function deriveCanonicalProviderChoices(
  catalog: CanonicalProviderCatalog,
  { allowUnavailableManagedModels = false }: { allowUnavailableManagedModels?: boolean } = {},
): CanonicalProviderChoice[] {
  return orderCanonicalProviderInstancesForDefault(catalog.instances).flatMap((instance) => {
    if (isLegacyMatrixSdkProvider(instance) || (!allowUnavailableManagedModels && instance.availability !== "available")) return [];
    const interactionMode = instance.supports.interactionModes[0];
    const permissionMode = instance.supports.permissionModes[0];
    if (!interactionMode || !permissionMode) return [];
    const personalChat = isChatgptPlanChatRoute({ instanceId: instance.id, driverKind: instance.driverKind });
    const harnessLabel = canonicalProviderInstanceHarnessLabel(instance);
    return instance.models.flatMap((model) => (allowUnavailableManagedModels
      ? canonicalProviderModelCanBeSelected(instance, model.id)
      : instance.availability === "available" && model.availability === "available") && canonicalChatSubscriptionSelectionMatches(instance, selectedOptionsFor(instance, model.id)) ? [{
      instanceId: instance.id,
      driverKind: instance.driverKind,
      harnessLabel,
      ...(personalChat ? { connectionLabel: "ChatGPT subscription" } : instance.connectionLabel ? { connectionLabel: instance.connectionLabel } : {}),
      modelId: model.id,
      modelLabel: model.displayName,
      interactionMode,
      interactionModes: [...instance.supports.interactionModes],
      permissionMode,
      permissionModes: [...instance.supports.permissionModes],
      options: [...instance.options],
      selectedOptions: selectedOptionsFor(instance, model.id),
      supportsCompanyDriveContext: instance.supports.resources.includes("organization_drive"),
      supportsFileAttachments: instance.supports.attachments.some((kind) => kind === "file" || kind === "image"),
    }] : []);
  });
}
