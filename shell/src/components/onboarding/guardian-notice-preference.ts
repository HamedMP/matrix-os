/** Per-browser memory of the closed Guardian notice. */
export const GUARDIAN_NOTICE_DISMISSED_KEY = "guardian-notice-dismissed-v1";

// Used when localStorage is unavailable (private mode, sandboxed frames).
let dismissedInMemory = false;

export function readNoticeDismissed(): boolean {
  if (dismissedInMemory) return true;
  try {
    return window.localStorage.getItem(GUARDIAN_NOTICE_DISMISSED_KEY) === "1";
  } catch (err: unknown) {
    console.warn("[guardian] notice preference unreadable", err instanceof Error ? err.name : typeof err);
    return false;
  }
}

export function rememberNoticeDismissed(): void {
  dismissedInMemory = true;
  try {
    window.localStorage.setItem(GUARDIAN_NOTICE_DISMISSED_KEY, "1");
  } catch (err: unknown) {
    console.warn("[guardian] notice preference not saved", err instanceof Error ? err.name : typeof err);
  }
}

/** Test-only: forget the in-memory fallback between cases. */
export function resetGuardianNoticeMemoryForTests(): void {
  dismissedInMemory = false;
}
