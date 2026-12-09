import { useEffect } from "react";

export const EGG_DURATION_MS = 1200;

/**
 * 76-E hatch moment: wobble → crack → land, at most 1.2 s. It never blocks
 * input: click or Esc skips it, and reduced motion skips it entirely.
 */
export function EggAnimation({ onDone, reducedMotion }: { onDone: () => void; reducedMotion: boolean }) {
  useEffect(() => {
    if (reducedMotion) { onDone(); return; }
    const timer = setTimeout(onDone, EGG_DURATION_MS);
    const skip = (event: KeyboardEvent) => { if (event.key === "Escape") onDone(); };
    window.addEventListener("keydown", skip);
    return () => { clearTimeout(timer); window.removeEventListener("keydown", skip); };
  }, [onDone, reducedMotion]);
  if (reducedMotion) return null;
  return (
    <button type="button" className="matrix-hatch-egg" aria-label="Hatching. Click to skip." onClick={onDone}>
      <span className="matrix-hatch-egg-shell" aria-hidden="true" />
    </button>
  );
}
