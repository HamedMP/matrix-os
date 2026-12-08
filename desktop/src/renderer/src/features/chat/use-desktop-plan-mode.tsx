import { useEffect, useState, type ReactNode } from "react";
import {
  ACT_INTERACTION_MODE, APPROVE_PLAN_TEXT, nextPlanInteractionMode, PLAN_INTERACTION_MODE, PlanModeControl, planModeSupported,
  useStudioV2Chat, type CanonicalComposerSelection,
} from "@matrix-os/ui";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { buildSharedChatComposerSubmission, type SharedChatComposerSubmission } from "./composer-reference-tokens";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

/**
 * Electron Desktop Plan mode (WS-5 A4). Approve switches the selection to Act mode, then submits
 * "Go ahead with the plan." once the composer has re-rendered with that selection, so the turn is admitted in Act mode.
 */
export function useDesktopPlanMode(input: {
  catalog: CanonicalProviderCatalog | null | undefined;
  selection: CanonicalComposerSelection | null;
  onSelectionChange(selection: CanonicalComposerSelection): void;
  onSubmit(submission: SharedChatComposerSubmission): void;
  canApprove: boolean;
  draftEmpty: boolean;
}): ReactNode {
  const { catalog, selection, onSelectionChange, onSubmit, canApprove, draftEmpty } = input;
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource) === true;
  const [pendingApprove, setPendingApprove] = useState(false);
  useEffect(() => {
    if (!pendingApprove || selection?.interactionMode !== ACT_INTERACTION_MODE) return;
    setPendingApprove(false);
    onSubmit(buildSharedChatComposerSubmission(APPROVE_PLAN_TEXT, []));
  }, [onSubmit, pendingApprove, selection?.interactionMode]);
  if (!enabled || !selection) return null;
  const instance = catalog?.instances.find((candidate) => candidate.id === selection.instanceId);
  return (
    <PlanModeControl
      supported={planModeSupported(instance?.supports.interactionModes, instance?.driverKind)}
      on={selection.interactionMode === PLAN_INTERACTION_MODE}
      onToggle={() => onSelectionChange({ ...selection, interactionMode: nextPlanInteractionMode(selection.interactionMode) })}
      canApprove={canApprove && !pendingApprove}
      draftEmpty={draftEmpty}
      onApprove={() => { setPendingApprove(true); onSelectionChange({ ...selection, interactionMode: ACT_INTERACTION_MODE }); }}
    />
  );
}
