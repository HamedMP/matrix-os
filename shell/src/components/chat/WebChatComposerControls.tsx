"use client";
import type { CanonicalProviderInstanceDescriptor, CanonicalProviderSetupAction } from "@matrix-os/contracts";
import { canonicalProviderModelRouteLabel, isChatgptPlanChatRoute, isManagedPiBotRoute, isMatrixAnthropicChatRoute } from "@matrix-os/contracts";
import { useState } from "react";
import { ChatComposerOptionControls, ChatMemorySwitch, ChatModelPicker, chatPermissionModeLabel, nextPlanInteractionMode, PlanModeControl, PLAN_INTERACTION_MODE, planModeSupported, useChatMemoryLearning, useStudioV2Chat, type ChatComposerOptionControl } from "@matrix-os/ui";
import { webWs5ChatClient } from "./web-ws5-chat-client";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { Cpu } from "@/lib/hugeicons";
import { openProviderSettings } from "@/lib/canonical-provider-setup";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { WebProviderDriverIcon, type useChatProviderState } from "../chat-app-provider-setup";

type ChatProviderState = ReturnType<typeof useChatProviderState>;

function glyphKind(route: { instanceId: string; driverKind: CanonicalProviderInstanceDescriptor["driverKind"] }) {
  return isManagedPiBotRoute(route) || isChatgptPlanChatRoute(route) || isMatrixAnthropicChatRoute(route) ? "kernel" : route.driverKind;
}

/** Model, effort and access pickers for the Web Chat composer toolbar, matching Electron Desktop. */
export function WebChatComposerControls({ providerState, lockedInstanceId, permissionModeRequest = 0, modelPickerRequest = 0, onSetupAction, plan, chatId }: {
  providerState: ChatProviderState;
  lockedInstanceId?: string;
  /** Bumping this opens the Permission mode picker (or the narrow Chat settings menu). */
  permissionModeRequest?: number;
  /** Bumping this opens the model and provider picker. */
  modelPickerRequest?: number;
  onSetupAction: (instance: CanonicalProviderInstanceDescriptor, action: CanonicalProviderSetupAction) => void;
  /** WS-5 Plan mode: Approve sends a follow-up in Act mode. */
  plan?: { canApprove: boolean; draftEmpty: boolean; onApprove(): void };
  /** The open canonical chat, for its "Remember this chat" switch. */
  chatId?: string | null;
}) {
  const { selected, activeInstance } = providerState;
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const planEnabled = useStudioV2Chat(flagSource) === true;
  const memory = useChatMemoryLearning(planEnabled ? webWs5ChatClient() : null, planEnabled && chatId?.startsWith("chat_") ? chatId : null);
  const label = canonicalProviderModelRouteLabel(activeInstance ?? undefined, providerState.displayModelLabel ?? "Choose model");
  const statusLabel = providerState.loading && providerState.selectionStatus !== "Credit reserved" ? null : providerState.selectionStatus;
  const controls: ChatComposerOptionControl[] = selected ? [
    ...selected.options.flatMap((option) => option.kind === "enum" && option.placement === "composer" ? [{
      id: option.id,
      label: option.label,
      value: String(selected.selectedOptions.find((value) => value.id === option.id)?.value ?? option.values?.[0]?.value ?? ""),
      options: (option.values ?? []).map((value) => ({ value: value.value, label: value.label })),
      onChange: (value: string) => providerState.selectOption(option.id, value),
    }] : []),
    {
      id: "permission-mode",
      label: "Permission mode",
      value: selected.permissionMode,
      options: selected.permissionModes.map((mode) => ({ value: mode, label: chatPermissionModeLabel(mode) })),
      openRequest: permissionModeRequest,
      onChange: providerState.selectPermissionMode,
    },
  ] : [];
  return (
    <>
      <ChatModelPicker
        catalog={providerState.catalog ?? undefined}
        choices={providerState.choices}
        selected={providerState.displaySelection ?? null}
        label={label}
        statusLabel={statusLabel}
        instanceId={providerState.displaySelection?.instanceId}
        modelId={providerState.displaySelection?.modelId}
        triggerIcon={activeInstance
          ? <WebProviderDriverIcon kind={glyphKind({ instanceId: activeInstance.id, driverKind: activeInstance.driverKind })} />
          : <Cpu size={15} aria-hidden="true" />}
        lockedInstanceId={lockedInstanceId}
        openRequest={modelPickerRequest}
        loading={providerState.loading}
        menuZIndex={SHELL_Z_INDEX.popover}
        renderDriverIcon={(kind) => <WebProviderDriverIcon kind={kind} />}
        renderIcon={(choice) => <WebProviderDriverIcon kind={glyphKind(choice)} small />}
        onSelect={providerState.select}
        onSetupAction={onSetupAction}
        onOpenSettings={openProviderSettings}
      />
      <ChatComposerOptionControls controls={controls} openRequest={permissionModeRequest} menuSide="top" menuZIndex={SHELL_Z_INDEX.popover} />
      {planEnabled && selected ? (
        <PlanModeControl supported={planModeSupported(selected.interactionModes, selected.driverKind)} on={selected.interactionMode === PLAN_INTERACTION_MODE}
          onToggle={() => providerState.selectInteractionMode(nextPlanInteractionMode(selected.interactionMode))}
          canApprove={plan?.canApprove} draftEmpty={plan?.draftEmpty}
          onApprove={plan ? () => { providerState.selectInteractionMode("default"); plan.onApprove(); } : undefined} />
      ) : null}
      <ChatMemorySwitch learning={memory.learning} shared={memory.shared} error={memory.error} onChange={(next) => { void memory.set(next); }} />
    </>
  );
}
