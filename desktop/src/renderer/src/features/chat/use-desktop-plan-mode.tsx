import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ACT_INTERACTION_MODE, APPROVE_PLAN_TEXT, nextPlanInteractionMode, PLAN_INTERACTION_MODE, PlanModeControl, planModeSupported,
  useStudioV2Chat, type CanonicalComposerSelection,
} from "@matrix-os/ui";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { buildSharedChatComposerSubmission, type SharedChatComposerSubmission } from "./composer-reference-tokens";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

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
}): ReactNode {
  const { catalog, selection, onSelectionChange, onSubmit, canApprove, draftEmpty, chatId = null } = input;
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource) === true;
  const latestSelection = useRef(selection);
  const latestChat = useRef(chatId);
  // Updated after each commit, never during render; the approval reads them when its send settles.
  useLayoutEffect(() => { latestSelection.current = selection; latestChat.current = chatId; });
  if (!enabled || !selection) return null;
  const instance = catalog?.instances.find((candidate) => candidate.id === selection.instanceId);
  return (
    <PlanModeControl
      supported={planModeSupported(instance?.supports.interactionModes, instance?.driverKind)}
      on={selection.interactionMode === PLAN_INTERACTION_MODE}
      onToggle={() => onSelectionChange({ ...selection, interactionMode: nextPlanInteractionMode(selection.interactionMode) })}
      canApprove={canApprove}
      draftEmpty={draftEmpty}
      onApprove={() => {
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
      }}
    />
  );
}
