import { canonicalChatSubscriptionSelectionMatches, canonicalComposerSelectionIsRunnable, resolveNewChatSelection } from "@matrix-os/ui";
import { canonicalChatTurnModes, type CanonicalChatExecutionControls, isLegacyMatrixSdkProvider, MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, MATRIX_PI_OPENAI_API_INSTANCE_ID } from "@matrix-os/contracts";
import type { CanonicalChatSummary, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyCanonicalComposerPreference,
  createCanonicalComposerSelection,
  type CanonicalComposerSelection,
} from "./canonical-composer-state";
import { useConnection } from "../../stores/connection";
import { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";
import { useProviderPreferences } from "../settings/provider-preferences";
import { useDesktopChatDefaults } from "./use-desktop-chat-defaults";

function rememberedOptions(
  catalog: CanonicalProviderCatalog,
  selection: CanonicalComposerSelection,
) {
  const instance = catalog.instances.find((candidate) => candidate.id === selection.instanceId);
  if (!instance) return [];
  return selection.options.filter((selected) => {
    const descriptor = instance.options.find((candidate) => candidate.id === selected.id);
    if (!descriptor) return false;
    if (descriptor.kind === "boolean") return typeof selected.value === "boolean";
    return typeof selected.value === "string"
      && descriptor.values?.some((candidate) => candidate.value === selected.value) === true;
  });
}

export function useCanonicalComposerSelection({
  catalog,
  catalogReady,
  initializeImmediately,
  chatId,
  currentSelection,
  boundInstanceId,
  executionControls,
  macReceiptRunId,
  projectId = null,
}: {
  catalog: CanonicalProviderCatalog;
  catalogReady: boolean;
  initializeImmediately: boolean;
  chatId: string | null;
  /** The project a new Chat draft belongs to; its project default applies before the owner's New chats default. */
  projectId?: string | null;
  currentSelection?: CanonicalChatSummary["currentSelection"];
  boundInstanceId?: string;
  executionControls?: CanonicalChatExecutionControls;
  macReceiptRunId?: string;
}) {
  const [selection, setSelection] = useState<CanonicalComposerSelection | null>(() => (
    initializeImmediately && !chatId && useProviderPreferences.getState().hydrated
      ? createCanonicalComposerSelection(catalog) : null
  ));
  const identityKey = useConnection(desktopProviderIdentityKey);
  const selectionIdentityKey = useRef(identityKey);
  const providerPreferencesHydrated = useProviderPreferences((state) => state.hydrated);
  const lastComposerInstanceId = useProviderPreferences((state) => state.lastComposerInstanceId);
  const setComposerSelection = useProviderPreferences((state) => state.setComposerSelection);
  // A new draft (no Chat yet), per project, re-reads the owner's defaults; an open Chat never does.
  const chatDefaults = useDesktopChatDefaults(chatId ? null : `draft:${projectId ?? ""}`);
  const composerSelectionTouched = useRef(false);
  const selectionChatId = useRef<string | null>(null);
  const observedCatalog = useRef(false);
  const controlsRunId = executionControls?.chatId === chatId ? executionControls.runId : undefined;
  const observedControlsRunId = useRef(controlsRunId);
  const receivingMacReceipt = controlsRunId !== undefined && controlsRunId === macReceiptRunId;

  useEffect(() => {
    void useProviderPreferences.getState().hydrate();
  }, []);

  useEffect(() => {
    const scopeChanged = selectionIdentityKey.current !== identityKey;
    selectionIdentityKey.current = identityKey;
    const chatChanged = selectionChatId.current !== chatId;
    const acceptedControlsChanged = observedControlsRunId.current !== controlsRunId;
    observedControlsRunId.current = controlsRunId;
    if (chatChanged || scopeChanged || (acceptedControlsChanged && !receivingMacReceipt)) {
      selectionChatId.current = chatId;
      composerSelectionTouched.current = false;
    }
    const hadObservedCatalog = observedCatalog.current && !chatChanged && !scopeChanged;
    observedCatalog.current = catalogReady;
    setSelection((current) => {
      if (!catalogReady) return null;
      // A cold read may restore an explicit personal source. Do not expose a
      // runnable replacement default before that intent is known. The user can
      // still choose a current route while preferences are loading.
      if (!chatId && !providerPreferencesHydrated && !composerSelectionTouched.current) return null;
      const currentInstance = catalog.instances.find((instance) => instance.id === current?.instanceId);
      const selectedChatInstance = currentSelection
        ? catalog.instances.find((instance) => instance.id === currentSelection.instanceId)
        : undefined;
      const rememberedInstance = lastComposerInstanceId
        ? catalog.instances.find((instance) => instance.id === lastComposerInstanceId)
        : undefined;
      const requiredInstance = boundInstanceId
        ? catalog.instances.find((instance) => instance.id === boundInstanceId)
        : chatId
          ? selectedChatInstance ?? currentInstance
          : rememberedInstance ?? currentInstance;
      const boundModes = canonicalChatTurnModes(catalog, currentSelection,
        executionControls?.chatId === chatId ? executionControls : undefined);
      const currentIsSupported = current && (!boundInstanceId || current.instanceId === boundInstanceId)
        && canonicalComposerSelectionIsRunnable(catalog, current);
      // A new Chat the owner has not changed starts from the project default, the owner's New chats default, then
      // this device's last choice, whichever can run now. Existing Chats keep their saved selection below.
      if (!chatId && !composerSelectionTouched.current) {
        const remembered = lastComposerInstanceId ? useProviderPreferences.getState().composerSelections[lastComposerInstanceId] : undefined;
        const resolved = resolveNewChatSelection({ catalog, defaults: chatDefaults, projectId,
          deviceLast: lastComposerInstanceId && remembered?.model
            ? { instanceId: lastComposerInstanceId, model: remembered.model, options: remembered.options, permissionMode: remembered.permissionMode }
            : null });
        if (resolved.selection && (!boundInstanceId || resolved.selection.instanceId === boundInstanceId)) return resolved.selection;
      }
      // A native receipt's acknowledgement runs Supervised without changing
      // the live owner's choice for this Chat. Opening the Chat anew still
      // follows canonical controls.
      if (!chatChanged && !scopeChanged && (composerSelectionTouched.current || receivingMacReceipt)
        && currentIsSupported) return current;
      if (!chatChanged && !scopeChanged && (composerSelectionTouched.current || hadObservedCatalog) && current
        && (!currentInstance || currentInstance.availability !== "available"
          || !currentInstance.models.some(model => model.id === current.model && model.availability === "available"))
        && (!boundInstanceId || current.instanceId === boundInstanceId)) return current;
      if (!chatChanged && !scopeChanged && composerSelectionTouched.current && current
        && [MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, MATRIX_PI_OPENAI_API_INSTANCE_ID].includes(current.instanceId)
        && (!boundInstanceId || current.instanceId === boundInstanceId)
        && (!currentInstance || currentInstance.availability !== "available"
          || !canonicalChatSubscriptionSelectionMatches(currentInstance, current.options)
          || !currentInstance.models.some(model => model.id === current.model && model.availability === "available"))) return current;
      // Existing Chats retain their saved route even when it cannot run. Choosing
      // a global default here would silently change the harness/account.
      if (chatId && currentSelection && (!requiredInstance
        || isLegacyMatrixSdkProvider(requiredInstance)
        || requiredInstance.availability !== "available"
        || !canonicalChatSubscriptionSelectionMatches(requiredInstance, currentSelection.options)
        || !requiredInstance.models.some((model) => model.id === currentSelection.model && model.availability === "available"))) {
        return {
          instanceId: boundInstanceId ?? currentSelection.instanceId,
          model: currentSelection.model,
          options: currentSelection.options ?? [],
          interactionMode: boundModes?.interactionMode ?? "default",
          permissionMode: boundModes?.permissionMode ?? "supervised",
        };
      }
      // A remembered funded or personal model is explicit intent too. Restore its exact
      // binding as unavailable instead of selecting a newly observed default.
      if (!chatId && lastComposerInstanceId && (["matrix_pi_default", MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, MATRIX_PI_OPENAI_API_INSTANCE_ID].includes(lastComposerInstanceId)
        || rememberedInstance?.observationState === "checking")
        && (!boundInstanceId || boundInstanceId === lastComposerInstanceId)) {
        const remembered = useProviderPreferences.getState().composerSelections[lastComposerInstanceId];
        if (!remembered?.model) return null;
        if (!rememberedInstance || rememberedInstance.availability !== "available"
          || !canonicalChatSubscriptionSelectionMatches(rememberedInstance, remembered.options)
          || !rememberedInstance.models.some(model => model.id === remembered.model && model.availability === "available")) {
          return {
            instanceId: lastComposerInstanceId,
            model: remembered.model,
            options: remembered.options,
            interactionMode: "default",
            permissionMode: remembered.permissionMode,
          };
        }
      }
      const next = requiredInstance
        ? createCanonicalComposerSelection(catalog, requiredInstance.id)
        : createCanonicalComposerSelection(catalog);
      if (!next || (chatId && boundInstanceId && next.instanceId !== boundInstanceId)) return null;
      const preference = useProviderPreferences.getState().composerSelections[next.instanceId];
      if (!chatId && preference && requiredInstance
        && !canonicalChatSubscriptionSelectionMatches(requiredInstance, preference.options)) return null;
      const preferred = applyCanonicalComposerPreference(
        catalog,
        next,
        preference,
      );
      const rememberedModel = currentSelection && currentSelection.instanceId === preferred.instanceId
        ? requiredInstance?.models.find((model) => (
            model.id === currentSelection.model && model.availability === "available"
          ))
        : undefined;
      return currentSelection && rememberedModel
        ? {
            ...preferred,
            ...boundModes,
            model: currentSelection.model,
            options: rememberedOptions(catalog, {
              ...preferred,
              options: currentSelection.options ?? preferred.options,
            }),
          }
        : preferred;
    });
  }, [
    boundInstanceId,
    identityKey,
    catalog,
    catalogReady,
    chatDefaults,
    chatId,
    currentSelection,
    controlsRunId,
    executionControls,
    lastComposerInstanceId,
    projectId,
    providerPreferencesHydrated,
    receivingMacReceipt,
  ]);

  const onSelectionChange = useCallback((nextSelection: CanonicalComposerSelection) => {
    composerSelectionTouched.current = true;
    setComposerSelection(nextSelection);
    setSelection(nextSelection);
  }, [setComposerSelection]);

  return {
    selection, onSelectionChange,
    scopeReady: selectionChatId.current === chatId && selectionIdentityKey.current === identityKey,
  };
}
