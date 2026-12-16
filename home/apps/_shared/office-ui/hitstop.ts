/**
 * Hitstop (spec 2788 §4, quality bar §8): on the few moments that matter —
 * accepting all agent revisions, adding an agent calendar proposal, sending
 * after confirmation — a 70 ms settle before the change, then one accent
 * pulse on the item. Skipped under `prefers-reduced-motion`, never used on
 * single accepts or triage. The action always runs; only its timing changes.
 */
export const HITSTOP_SETTLE_MS = 70;
export const HITSTOP_PULSE_MS = 420;
export const HITSTOP_CLASS = "oui-hitstop";

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function withHitstop(action: () => void, target?: Element | null): void {
  if (reducedMotion()) {
    action();
    return;
  }
  setTimeout(() => {
    action();
    if (!target) return;
    target.classList.remove(HITSTOP_CLASS);
    // Restart the pulse even when the class was just removed.
    void (target as HTMLElement).offsetWidth;
    target.classList.add(HITSTOP_CLASS);
    setTimeout(() => target.classList.remove(HITSTOP_CLASS), HITSTOP_PULSE_MS);
  }, HITSTOP_SETTLE_MS);
}
