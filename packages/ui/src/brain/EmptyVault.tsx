import { Brain, PenLine, Sparkles } from "lucide-react";

export interface EmptyVaultProps {
  onStartWriting(): void;
  busy: boolean;
  /** Opens Her onboarding; omitted when it is not available, so no dead button shows. */
  onMeet?: () => void;
}

/** L6.3: an empty vault is onboarding: "Meet your brain" first, "Start writing" second. */
export function EmptyVault({ onStartWriting, busy, onMeet }: EmptyVaultProps) {
  return (
    <div className="mxb-empty">
      <div className="mxb-empty__icon" aria-hidden="true"><Brain size={18} /></div>
      <h2 className="mxb-empty__title">Your brain is empty</h2>
      <p className="mxb-empty__body">
        Notes, people and projects you save land here. Start with a note; everything stays as Markdown files in ~/brain.
      </p>
      <div className="mxb-empty__actions">
        {onMeet && (
          <button type="button" className="mxb-button mxb-button--primary" onClick={onMeet}>
            <Sparkles size={14} aria-hidden="true" /> Meet your brain
          </button>
        )}
        <button type="button" className={`mxb-button${onMeet ? "" : " mxb-button--primary"}`} onClick={onStartWriting} disabled={busy}>
          <PenLine size={14} aria-hidden="true" /> Start writing
        </button>
      </div>
    </div>
  );
}
