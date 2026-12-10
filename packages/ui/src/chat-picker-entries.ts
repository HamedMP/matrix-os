import type { CanonicalProviderCatalog, CanonicalProviderDriverKind, CanonicalProviderInstanceDescriptor } from "@matrix-os/contracts";
import {
  canonicalProviderModelCanBeSelected,
  canonicalProviderFundingState,
  isLegacyMatrixSdkProvider,
  isChatgptPlanBotRoute,
  isChatgptPlanChatRoute,
  isMatrixAnthropicBotRoute,
  isMatrixAnthropicChatRoute,
  isMatrixOpenAiBotRoute,
  isMatrixOpenAiChatRoute,
  MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID,
} from "@matrix-os/contracts";
import { canonicalChatSubscriptionSelectionMatches, canonicalProviderAvailabilityLabel, orderCanonicalProviderInstancesForDefault, type CanonicalProviderChoice } from "./canonical-provider-choice.js";

export interface ChatPickerEntry {
  id: string;
  label: string;
  iconKind: CanonicalProviderDriverKind;
  instances: CanonicalProviderInstanceDescriptor[];
  capabilityClass: CanonicalProviderCatalog["drivers"][number]["capabilityClass"];
}

/** Empty unavailable Bot-plan descriptors have no model or setup capability to inspect. */
function isEmptyBotPlaceholder(instance: CanonicalProviderInstanceDescriptor): boolean {
  return instance.driverKind === "matrix_bot" && instance.availability === "unavailable"
    && instance.models.length === 0 && instance.setupActions.length === 0;
}

/** Matrix AI groups presentation only; each funding source retains its executable identity. */
export function deriveChatPickerEntries(catalog: CanonicalProviderCatalog): ChatPickerEntry[] {
  const visibleInstances = catalog.instances.filter(instance => {
    const route = { instanceId: instance.id, driverKind: instance.driverKind };
    return instance.supports.rootChat || !(isChatgptPlanBotRoute(route) || isMatrixAnthropicBotRoute(route) || isMatrixOpenAiBotRoute(route));
  });
  const managed = visibleInstances.filter(instance => {
    const route = { instanceId: instance.id, driverKind: instance.driverKind };
    return instance.driverKind === "matrix_pi" && (instance.id === "matrix_pi_default"
      || isChatgptPlanChatRoute(route) || isMatrixAnthropicChatRoute(route) || isMatrixOpenAiChatRoute(route));
  });
  return [{ id: "matrix-ai", label: "Matrix AI", iconKind: "kernel", instances: managed, capabilityClass: "system_agent" },
    ...catalog.drivers.flatMap(driver => visibleInstances.filter(instance => instance.driverKind === driver.kind && !isLegacyMatrixSdkProvider(instance) && !isEmptyBotPlaceholder(instance)
      && !managed.some(candidate => candidate.id === instance.id))
      .map(instance => ({ id: instance.id, label: instance.displayName, iconKind: instance.driverKind,
        instances: [instance], capabilityClass: driver.capabilityClass })))];
}

export function chatPickerEntryForSelection(entries: ChatPickerEntry[], instanceId?: string): string {
  return entries.find(entry => entry.instances.some(instance => instance.id === instanceId))?.id
    ?? entries.find(entry => entry.instances.length > 0)?.id ?? entries[0]?.id ?? "";
}

export function chatPickerEntryInstance(entry?: ChatPickerEntry): CanonicalProviderInstanceDescriptor | undefined {
  return entry?.instances.find(instance => instance.availability === "available")
    ?? entry?.instances.find(instance => canonicalProviderFundingState(instance) === "credit_reserved")
    ?? entry?.instances[0];
}

/** Recovery is source-specific even when another source makes the category ready. */
export function chatPickerEntryRecoveryInstances(entry?: ChatPickerEntry, selectedInstanceId?: string): CanonicalProviderInstanceDescriptor[] {
  return (entry?.instances ?? []).filter(instance => instance.availability !== "available")
    .sort((left, right) => Number(right.id === selectedInstanceId) - Number(left.id === selectedInstanceId));
}

export interface ChatPickerModelRow {
  instanceId: string;
  modelId: string;
  modelLabel: string;
  modelAvailability: CanonicalProviderInstanceDescriptor["models"][number]["availability"];
  harnessLabel: string;
  connectionLabel?: string;
  driverKind: CanonicalProviderDriverKind;
  /** Selection intent is catalog-backed; execution readiness is checked separately. */
  choice?: CanonicalProviderChoice;
}

export function deriveChatPickerModelRows(
  catalog: CanonicalProviderCatalog,
  choices: readonly CanonicalProviderChoice[],
): ChatPickerModelRow[] {
  return orderCanonicalProviderInstancesForDefault(catalog.instances.filter(instance => !isLegacyMatrixSdkProvider(instance))).flatMap(instance => instance.models.flatMap(model => {
    const choice = canonicalProviderModelCanBeSelected(instance, model.id)
      ? choices.find(candidate => candidate.instanceId === instance.id && candidate.driverKind === instance.driverKind && candidate.modelId === model.id
        && canonicalChatSubscriptionSelectionMatches(instance, candidate.selectedOptions))
      : undefined;
    const managed = instance.id === "matrix_pi_default" && instance.driverKind === "matrix_pi";
    const personal = isChatgptPlanChatRoute({ instanceId: instance.id, driverKind: instance.driverKind });
    const apiPaid = isMatrixAnthropicChatRoute({ instanceId: instance.id, driverKind: instance.driverKind });
    // Retain prior executable-only discovery for other harnesses.
    if (!choice && !managed && !apiPaid && instance.id !== MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID
      && instance.observationState !== "checking") return [];
    return [{
      instanceId: instance.id, modelId: model.id, modelLabel: model.displayName, modelAvailability: model.availability,
      harnessLabel: managed || personal || apiPaid ? "Matrix AI" : choice?.harnessLabel ?? instance.displayName,
      connectionLabel: personal ? "ChatGPT subscription" : instance.connectionLabel, driverKind: instance.driverKind,
      ...(choice ? { choice } : {}),
    }];
  }));
}

export function chatPickerModelAvailabilityLabel(row: ChatPickerModelRow, instance?: CanonicalProviderInstanceDescriptor, now: number = Date.now()): string {
  if (!instance) return "Access not verified";
  if (instance.availability === "available" && row.modelAvailability !== "available") return "Model unavailable";
  return canonicalProviderAvailabilityLabel(instance, now);
}
