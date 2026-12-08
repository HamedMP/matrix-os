import { useState } from "react";

export type NoAccountsChoice = "handoff" | "matrix_credit" | "wait";

export interface NoAccountsOption {
  id: NoAccountsChoice;
  title: string;
  detail: string;
  /** Right-hand hint ("61% used", "$7.40 left", "1h 12m"); omitted when unknown. */
  hint?: string;
}

/**
 * 5.6b (Figma 3079:27581): every account of a harness hit its limit. Shown
 * once per session; the session is paused after its current step and
 * nothing is lost. Only options the host can actually offer are listed:
 * Matrix AI credit only when WS-16's credit state says there is credit.
 */
export function NoAccountsDialog({ harnessLabel, sessionLabel, options, onContinue, onKeepPaused, onAddAccount, busy = false, error = null }: {
  harnessLabel: string;
  sessionLabel: string;
  options: readonly NoAccountsOption[];
  onContinue(choice: NoAccountsChoice): void;
  onKeepPaused(): void;
  onAddAccount?: () => void;
  /** An answer is being saved; both actions wait. */
  busy?: boolean;
  /** A plain-words failure from the host; the dialog stays open. */
  error?: string | null;
}) {
  const [choice, setChoice] = useState<NoAccountsChoice | null>(options[0]?.id ?? null);
  return (
    <div className="mx-dialog-backdrop">
      <div className="mx-dialog mx-no-accounts" role="dialog" aria-modal="true" aria-labelledby="mx-no-accounts-title">
        <h2 id="mx-no-accounts-title" className="mx-dialog__title">No {harnessLabel} accounts left</h2>
        <p className="mx-dialog__lede">Every {harnessLabel} account in your pool hit its limit. {sessionLabel} is paused; nothing is lost.</p>
        <div role="radiogroup" aria-label="How to continue" className="mx-no-accounts__options">
          {options.map((option) => (
            <label key={option.id} className="mx-no-accounts__option" data-selected={choice === option.id ? "true" : undefined}>
              <input type="radio" name="no-accounts" checked={choice === option.id} onChange={() => setChoice(option.id)} />
              <span className="mx-no-accounts__text"><strong>{option.title}</strong><small>{option.detail}</small></span>
              {option.hint ? <span className="mx-no-accounts__hint">{option.hint}</span> : null}
            </label>
          ))}
        </div>
        {error ? <p role="alert" className="mx-settings-error">{error}</p> : null}
        <div className="mx-dialog__actions">
          {onAddAccount ? <button type="button" className="mx-button" onClick={onAddAccount}>Add account</button> : null}
          <span style={{ flex: 1 }} />
          <button type="button" className="mx-button mx-button--quiet" disabled={busy} onClick={onKeepPaused}>Keep paused</button>
          <button type="button" className="mx-button mx-button--primary" disabled={!choice || busy} onClick={() => choice && onContinue(choice)}>Continue</button>
        </div>
      </div>
    </div>
  );
}
