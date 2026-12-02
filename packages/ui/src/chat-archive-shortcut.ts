export const CHAT_ARCHIVE_UNDO_REQUEST = "matrix:chat-archive-undo-request";

/** Let the shell's Edit Undo owner offer the key to the active Chat first. */
export function requestChatArchiveUndoShortcut(keyboardEvent: KeyboardEvent): boolean {
  return !window.dispatchEvent(new CustomEvent(CHAT_ARCHIVE_UNDO_REQUEST, { cancelable: true, detail: keyboardEvent }));
}
