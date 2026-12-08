export const ARCHIVE_RESTORE_UNDO_MS = 10_000;
export const ARCHIVE_DELETE_HOLD_MS = 5_000;

/** Studio v2 (spec 2783 B3, L11.1–L11.3): copy, place labels, Open after restore. Off when the flags are off. */
export interface ArchivedStudioOptions { computerLabel?: string; onOpenChat?(chatId: string): void }

/** "Chat · matrix-os" / "Chat · Main computer". */
export function archivedPlaceLabel(projectName: string | undefined, computerLabel: string | undefined): string {
  return `Chat · ${projectName ?? computerLabel ?? "this computer"}`;
}

/** L11.2: "Restored “<name>” · Back in <project> on <computer>." */
export function archivedRestoredSentence(title: string, projectName: string | undefined, computerLabel: string | undefined): string {
  const where = [projectName, computerLabel ? `on ${computerLabel}` : undefined].filter(Boolean).join(" ");
  return `Restored “${title}” · Back in ${where || "your chats"}.`;
}
