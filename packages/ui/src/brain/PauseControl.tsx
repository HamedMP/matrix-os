import { Pause, Play } from "lucide-react";
import type { BrainPauseState } from "./brain-pause.js";

/** Pause/Resume in the Brain header (S-3). Hidden until settings load; never a guessed state. */
export function PauseButton({ state, onToggle }: { state: BrainPauseState; onToggle(): void }) {
  const settings = state.settings;
  if (!settings) return null;
  return (
    <button type="button" className="mxb-button mxb-header__action" onClick={onToggle} disabled={state.pending}
      aria-pressed={settings.paused} title={settings.paused ? "Resume learning" : "Pause learning"}>
      {settings.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
      {settings.paused ? "Resume" : "Pause"}
    </button>
  );
}

/** Paused (Figma C11 3166:114901). Editing your own notes stays possible while paused. */
export function PausedBanner({ state, onResume, onDismissError }: { state: BrainPauseState; onResume(): void; onDismissError(): void }) {
  if (state.error) {
    return (
      <div className="mxb-banner mxb-banner--error" role="alert">
        <span>{state.error}</span>
        <button type="button" className="mxb-button" onClick={onDismissError}>Dismiss</button>
      </div>
    );
  }
  if (!state.settings?.paused) return null;
  return (
    <div className="mxb-banner" role="status">
      <Pause size={14} aria-hidden="true" />
      <span>Brain is paused. What it learned stays on this computer until you decide.</span>
      <button type="button" className="mxb-button" onClick={onResume} disabled={state.pending}>Resume</button>
    </div>
  );
}
