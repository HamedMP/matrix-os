import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";

type QueuedTurnPart = CanonicalChatQueuedTurn["parts"][number];

/**
 * Queued-turn edit rules shared by Web and Electron Desktop (the queued row's Edit pencil). Editing never removes the
 * queued turn: the composer takes the turn's text, the row stays held while it is edited, and a save replaces the
 * turn in place (PATCH `/api/chats/:id/queued-turns/:queuedTurnId`), keeping its references and attachments. If the
 * run claims the turn first, edit mode ends and the draft stays as an ordinary draft.
 */
export const QUEUED_EDIT_PLACEHOLDER = "Edit queued message…";

/** The generic failure for a save the gateway refused; the queued row keeps its old content. */
export const QUEUED_EDIT_SAVE_FAILED = "The queued message could not be saved. Refresh and try again.";

/** The draft an edit starts from: the turn's text parts, one per line. */
export function queuedTurnEditText(turn: Pick<CanonicalChatQueuedTurn, "parts">): string {
  return turn.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
}

/** The saved parts: the turn's non-text parts (references, attachments) first, then the edited parts. */
export function queuedTurnEditParts(turn: Pick<CanonicalChatQueuedTurn, "parts">, edited: QueuedTurnPart[]): QueuedTurnPart[] {
  return [...turn.parts.filter((part) => part.type !== "text"), ...edited];
}

/** False once the chat changed or the turn left the queue (claimed by the run, cancelled), which ends edit mode. */
export function queuedTurnStillQueued(turn: Pick<CanonicalChatQueuedTurn, "id" | "chatId">, chatId: string | null | undefined,
  queuedTurns: readonly Pick<CanonicalChatQueuedTurn, "id">[]): boolean {
  return chatId === turn.chatId && queuedTurns.some((candidate) => candidate.id === turn.id);
}
