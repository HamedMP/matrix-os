import { Brain, PenLine } from "lucide-react";

export interface EmptyVaultProps {
  onStartWriting(): void;
  busy: boolean;
}

/** L6.3: an empty vault is onboarding. "Meet your brain" joins in 7B-L3. */
export function EmptyVault({ onStartWriting, busy }: EmptyVaultProps) {
  return (
    <div className="mxb-empty">
      <div className="mxb-empty__icon" aria-hidden="true"><Brain size={18} /></div>
      <h2 className="mxb-empty__title">Your brain is empty</h2>
      <p className="mxb-empty__body">
        Notes, people and projects you save land here. Start with a note; everything stays as Markdown files in ~/brain.
      </p>
      <div className="mxb-empty__actions">
        <button type="button" className="mxb-button mxb-button--primary" onClick={onStartWriting} disabled={busy}>
          <PenLine size={14} aria-hidden="true" /> Start writing
        </button>
      </div>
    </div>
  );
}
