import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  ACT_INTERACTION_MODE, APPROVE_PLAN_TEXT, nextPlanInteractionMode, PLAN_INTERACTION_MODE, PlanModeControl, planModeSupported,
  type CanonicalComposerSelection,
} from "@matrix-os/ui";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { buildSharedChatComposerSubmission, type SharedChatComposerSubmission } from "./composer-reference-tokens";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/**
 * Electron Desktop Plan mode (WS-5 A4). Approve switches the selection to Act mode and submits
 * "Go ahead with the plan." with an explicit Act-mode override, so the turn never runs in Plan mode.
 */
export function useDesktopPlanMode(input: {
  catalog: CanonicalProviderCatalog | null | undefined;
  selection: CanonicalComposerSelection | null;
  onSelectionChange(selection: CanonicalComposerSelection): void;
  onSubmit(submission: SharedChatComposerSubmission): void | Promise<unknown>;
  canApprove: boolean;
  draftEmpty: boolean;
  /** The chat this composer belongs to; an approval settling after another chat opens leaves that chat alone. */
  chatId?: string | null;
  /** Bumped by Studio's Plan card (Figma 83.5): approve through this same path. */
  approveRequest?: number;
  /** False when the Plan card holds the one Approve plan button. */
  approveButton?: boolean;
}): ReactNode {
  const { catalog, selection, onSelectionChange, onSubmit, canApprove, draftEmpty, chatId = null, approveRequest = 0, approveButton = true } = input;
  const enabled = useDesktopStudioV2Chat() === true;
  const latestSelection = useRef(selection);
  const latestChat = useRef(chatId);
  // Updated after each commit, never during render; the approval reads them when its send settles.
  useLayoutEffect(() => { latestSelection.current = selection; latestChat.current = chatId; });
  const approve = () => {
    if (!selection) return;
    // Submit first, then switch to Act: changing the selection mid-submission would cancel the approval turn.
    const approvedKey = JSON.stringify(selection);
    const approvedChat = chatId;
    const approved = onSubmit({ ...buildSharedChatComposerSubmission(APPROVE_PLAN_TEXT, []), interactionMode: ACT_INTERACTION_MODE });
    void Promise.resolve(approved).catch((error: unknown) => {
      console.warn("[chat] Plan approval send failed:", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => {
      // Only if nothing changed meanwhile (another chat, model or mode): never write stale settings back.
      if (latestChat.current === approvedChat && JSON.stringify(latestSelection.current) === approvedKey) onSelectionChange({ ...selection, interactionMode: ACT_INTERACTION_MODE });
    });
  };
  const approveRequested = useEffectEvent(() => { if (enabled && canApprove && draftEmpty) approve(); });
  const handledRequest = useRef(approveRequest);
  useEffect(() => {
    if (approveRequest === handledRequest.current) return;
    handledRequest.current = approveRequest;
    approveRequested();
  }, [approveRequest]);
  if (!enabled || !selection) return null;
  const instance = catalog?.instances.find((candidate) => candidate.id === selection.instanceId);
  return (
    <PlanModeControl
      supported={planModeSupported(instance?.supports.interactionModes, instance?.driverKind)}
      on={selection.interactionMode === PLAN_INTERACTION_MODE}
      onToggle={() => onSelectionChange({ ...selection, interactionMode: nextPlanInteractionMode(selection.interactionMode) })}
      canApprove={canApprove}
      draftEmpty={draftEmpty}
      approveButton={approveButton}
      onApprove={approve}
    />
  );
}
