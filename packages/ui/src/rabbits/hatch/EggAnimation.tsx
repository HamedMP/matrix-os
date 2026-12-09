import { useEffect } from "react";

export const EGG_DURATION_MS = 1200;

/**
 * 76-E hatch moment (FR-11). While the hatch request is in flight the egg wobbles; there is nothing to skip to yet,
 * so it is a status, not a control. Once the rabbit exists it cracks and lands in at most 1.2 s, and click or Esc
 * skips that. Reduced motion shows neither phase.
 */
export function EggAnimation({ onDone, reducedMotion, pending = false }: { onDone: () => void; reducedMotion: boolean; pending?: boolean }) {
  useEffect(() => {
    if (pending) return;
    if (reducedMotion) { onDone(); return; }
    const timer = setTimeout(onDone, EGG_DURATION_MS);
    const skip = (event: KeyboardEvent) => { if (event.key === "Escape") onDone(); };
    window.addEventListener("keydown", skip);
    return () => { clearTimeout(timer); window.removeEventListener("keydown", skip); };
  }, [onDone, reducedMotion, pending]);
  if (reducedMotion) return null;
  if (pending) {
    return (
      <div className="matrix-hatch-egg" role="status" aria-label="Hatching your rabbit" data-pending="">
        <span className="matrix-hatch-egg-shell" aria-hidden="true" />
      </div>
    );
  }
  return (
    <button type="button" className="matrix-hatch-egg" aria-label="Hatching. Click to skip." onClick={onDone}>
      <span className="matrix-hatch-egg-shell" aria-hidden="true" />
    </button>
  );
}
