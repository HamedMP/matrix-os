"use client";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { QueuedTurnsPanel, type QueuedTurnAction } from "@matrix-os/ui";
import { useState } from "react";

const FAILURE: Record<Exclude<QueuedTurnAction, "move">, string> = {
  cancel: "Queued request could not be cancelled. Try again.",
  steer: "Queued message could not be steered. Try again.",
};

/**
 * Web Chat's queued turns, attached above the composer like Electron Desktop. Edit puts a turn's text in the composer
 * (the host owns the edit, as on Electron); while a turn is being edited the rows hold their actions. Reordering stays
 * Electron-only.
 */
export function WebChatQueuedTurns({ turns, canSteer = false, onCancel, onSteer, onEdit, editingQueuedTurnId = null }: {
  turns: CanonicalChatQueuedTurn[];
  canSteer?: boolean;
  onCancel?: (id: string) => Promise<boolean>;
  onSteer?: (id: string) => Promise<boolean>;
  onEdit?: (id: string) => void;
  editingQueuedTurnId?: string | null;
}) {
  const [pendingAction, setPendingAction] = useState<{ queuedTurnId: string; action: QueuedTurnAction } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (queuedTurnId: string, action: Exclude<QueuedTurnAction, "move">, operation?: (id: string) => Promise<boolean>) => {
    if (!operation || pendingAction) return;
    setPendingAction({ queuedTurnId, action }); setError(null);
    // react-doctor-disable-next-line react-hooks-js/todo -- Keep the queue action guard released in finally on both network and application failures.
    try { if (!await operation(queuedTurnId)) setError(FAILURE[action]); }
    catch (failure: unknown) {
      console.warn(`[chat] Queue ${action} failed:`, failure instanceof Error ? failure.name : "UnknownError");
      setError(FAILURE[action]);
    } finally { setPendingAction(null); }
  };
  if (!turns.length) return null;
  return <>
    <QueuedTurnsPanel
      turns={turns}
      disabled={!onCancel || Boolean(editingQueuedTurnId)}
      canSteer={canSteer && Boolean(onSteer)}
      canEdit={Boolean(onEdit)}
      pendingAction={pendingAction}
      editingQueuedTurnId={editingQueuedTurnId}
      onSteer={(id) => void run(id, "steer", onSteer)}
      onCancel={(id) => void run(id, "cancel", onCancel)}
      {...(onEdit ? { onEdit } : {})}
    />
    {error ? <p role="alert" className="relative z-[2] mt-3 px-1 text-xs text-destructive">{error}</p> : null}
  </>;
}
