/**
 * ⌘W while focus is inside a chat's side panel (Hamed 2026-12-13): it closes the panel's selected tab instead of
 * the whole chat. The panel that holds focus handles the request and marks it handled.
 */
export const INSPECTOR_CLOSE_SELECTED = "matrix:inspector-close-selected";

/** True when a focused side panel took the close. */
export function closeFocusedInspectorTab(): boolean {
  const focused = document.activeElement;
  if (!focused?.closest?.("[data-work-files-inspector]")) return false;
  const request = new CustomEvent(INSPECTOR_CLOSE_SELECTED, { cancelable: true });
  return !window.dispatchEvent(request);
}
