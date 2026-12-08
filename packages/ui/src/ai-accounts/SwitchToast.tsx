import type { AccountSwitchEvent } from "@matrix-os/contracts/ai-accounts";

/**
 * 5.6 (Figma 3063:19903): a quiet toast after an automatic switch. Routine,
 * so no hitstop. Undo moves the session back for its next turn.
 */
export function SwitchToast({ event, onUndo, onChooseAnother, onDismiss }: {
  event: AccountSwitchEvent;
  onUndo(): void;
  onChooseAnother?: () => void;
  onDismiss(): void;
}) {
  if (event.outcome !== "switched" || !event.toLabel) return null;
  return (
    <div className="mx-switch-toast" role="status" aria-live="polite">
      <span>Hit the limit. Switched to <strong>{event.toLabel}</strong>, same model ({event.model}), full context.</span>
      <button type="button" className="mx-button mx-button--quiet" onClick={onUndo}>Undo</button>
      {onChooseAnother ? <button type="button" className="mx-button mx-button--quiet" onClick={onChooseAnother}>Choose another</button> : null}
      <button type="button" className="mx-button mx-button--quiet" aria-label="Dismiss" onClick={onDismiss}>×</button>
    </div>
  );
}
