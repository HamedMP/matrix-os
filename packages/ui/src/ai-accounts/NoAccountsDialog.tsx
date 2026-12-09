import { useId, useState } from "react";
import { ArrowRightLeft, Gauge, Plus, Terminal } from "lucide-react";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { HarnessIcon } from "../agents-providers/AgentRow.js";
import type { ProviderHarnessKind } from "@matrix-os/contracts";

export type NoAccountsChoice = "handoff" | "matrix_credit" | "wait";

export interface NoAccountsOption {
  id: NoAccountsChoice;
  title: string;
  detail: string;
  /** Right-hand hint ("61% used", "$7.40 left", "1h 12m"); omitted when unknown. */
  hint?: string;
  targetHarness?: ProviderHarnessKind;
}

/**
 * 5.6b (Figma 3079:27581): every account of a harness hit its limit. Shown
 * once per session; the session is paused after its current step and
 * nothing is lost. Only options the host can actually offer are listed:
 * Matrix AI credit only when WS-16's credit state says there is credit.
 */
export function NoAccountsDialog({ harnessLabel, sessionLabel, exhaustedAccounts, options, onContinue, onKeepPaused, onAddAccount, busy = false, error = null }: {
  harnessLabel: string;
  sessionLabel: string;
  exhaustedAccounts?: readonly string[];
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
  const group = useId();
  const selected = options.find(option => option.id === choice);
  const title = `No ${harnessLabel} accounts left`;
  return (
    <Dialog open tone="studio" aria-label={title} className="mx-no-accounts" onClose={() => { if (!busy) onKeepPaused(); }}>
      <h2 className="st-dialog-title"><Gauge size={16} aria-hidden />{title}</h2>
      <p className="st-dialog-desc">{exhaustedAccounts?.length
        ? `${new Intl.ListFormat("en").format(exhaustedAccounts)} limits reached · ${sessionLabel} paused.`
        : `All ${harnessLabel} accounts reached their limit. ${sessionLabel} is paused.`}</p>
      <div role="radiogroup" aria-label="How to continue" className="mx-no-accounts__options">
        {options.map(option => (
          <label key={option.id} className="mx-no-accounts__option" data-selected={choice === option.id || undefined}>
            <input type="radio" name={group} disabled={busy} checked={choice === option.id} onChange={() => setChoice(option.id)} />
            {option.id === "matrix_credit" ? <AgentMark agent="matrix" /> : option.id === "wait"
              ? <Terminal size={16} aria-hidden /> : option.targetHarness
                ? <HarnessIcon harness={option.targetHarness} /> : <ArrowRightLeft size={16} aria-hidden />}
            <span className="mx-no-accounts__text"><strong>{option.title}</strong><small>{option.detail}</small></span>
            {option.hint && <span className="mx-no-accounts__hint">{option.hint}</span>}
          </label>
        ))}
      </div>
      {error && <p role="alert" className="mx-settings-error">{error}</p>}
      <div className="mx-dialog__actions">
        {onAddAccount && <Button tone="studio" variant="outline" size="sm" disabled={busy} onClick={onAddAccount}><Plus size={14} aria-hidden />Add account</Button>}
        <Button className="mx-no-accounts__pause" tone="studio" variant="ghost" size="sm" disabled={busy} onClick={onKeepPaused}>Keep paused</Button>
        <Button tone="studio" size="sm" disabled={!selected || busy} onClick={() => selected && onContinue(selected.id)}>Continue</Button>
      </div>
    </Dialog>
  );
}
