import { useRef } from "react";
import { Dialog } from "../../../../_shared/office-ui";

export function ConfirmSend({ open, pending, onReview, onConfirm, onCancel }: {
  open: boolean;
  pending: number;
  onReview(): void;
  onConfirm(): void;
  onCancel(): void;
}) {
  const review = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onClose={onCancel} title="Unresolved changes" role="alertdialog" size="sm"
      initialFocusRef={review} dismissOnBackdrop={false}
      description={`Review ${pending === 1 ? "one pending change" : `${pending} pending changes`}, or accept them to send.`}
      footer={<>
        <button type="button" className="oui-button oui-button--ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="oui-button" ref={review} onClick={onReview}>Review</button>
        <button type="button" className="oui-button oui-button--primary" onClick={onConfirm}>Accept all and send</button>
      </>}
    />
  );
}

export interface DiscardDialogProps {
  open: boolean;
  onDiscard(): void;
  onCancel(): void;
}

export function DiscardDialog({ open, onDiscard, onCancel }: DiscardDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      role="alertdialog"
      size="sm"
      title="Discard this draft?"
      description="The draft is deleted from your mailbox too. This cannot be undone."
      initialFocusRef={cancelRef}
      footer={(
        <>
          <button type="button" className="oui-button oui-button--ghost" ref={cancelRef} onClick={onCancel}>Keep editing</button>
          <button type="button" className="oui-button oui-button--danger" onClick={onDiscard}>Discard</button>
        </>
      )}
    />
  );
}
