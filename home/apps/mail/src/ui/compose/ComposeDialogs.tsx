import { useRef } from "react";
import { Dialog } from "../../../../_shared/office-ui";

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
