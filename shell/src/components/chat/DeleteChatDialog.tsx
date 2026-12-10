"use client";

import { useCallback } from "react";
import { useChatDeleteConfirmation } from "@matrix-os/ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";

export interface DeleteChatTarget {
  id: string;
  title: string;
}

/** Same copy and failure behavior as Electron's DeleteConversationDialog. */
export function DeleteChatDialog({ target, deleting, error, onCancel, onConfirm }: {
  target: DeleteChatTarget | null;
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const title = target ? `Delete ${target.title}?` : "Delete chat?";
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !deleting) onCancel(); }}>
      <DialogContent role="alertdialog" aria-label={title} showCloseButton={false} className="sm:max-w-[400px]"
        style={{ zIndex: SHELL_Z_INDEX.appDialog }} overlayStyle={{ zIndex: SHELL_Z_INDEX.appDialog }}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>This permanently deletes this chat and its messages. This action cannot be undone.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={deleting} onClick={onCancel}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={deleting} onClick={onConfirm}>{deleting ? "Deleting chat" : "Delete chat"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Dialog state for one pending deletion; failures keep the dialog open with fixed copy. A confirmation belongs to the
 * `authority` (computer and chat connection) that opened it: after a switch it is dropped, and a late answer from
 * the old authority never closes the new one's dialog.
 */
export function useDeleteChatDialog(onDelete?: (id: string) => Promise<boolean>, authority?: unknown) {
  const remove = useCallback((target: DeleteChatTarget) => onDelete!(target.id), [onDelete]);
  return useChatDeleteConfirmation({ authority, remove: onDelete ? remove : undefined });
}
