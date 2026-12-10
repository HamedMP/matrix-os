import type { FormEvent } from "react";
import type { Cadence } from "./model";

export const CURRENCIES = ["EUR", "USD", "GBP", "SEK", "NOK", "DKK", "CHF", "CAD", "AUD", "JPY"];

export interface Draft { id: string | null; name: string; amount: string; currency: string; cadence: Cadence; renewsOn: string; remind: string; cancelUrl: string }

interface Props {
  draft: Draft;
  error: string | null;
  saving: boolean;
  onChange(next: Draft): void;
  onSubmit(event: FormEvent): void;
  onCancel(): void;
}

export function SubscriptionForm({ draft, error, saving, onChange, onSubmit, onCancel }: Props) {
  return (
    <form className="bp-card bp-form" onSubmit={onSubmit} aria-label={draft.id ? "Edit subscription" : "Add subscription"}>
      <fieldset className="bp-form__row" disabled={saving}>
        <label className="bp-field">Service<input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></label>
        <label className="bp-field">Amount<input inputMode="decimal" value={draft.amount} onChange={(e) => onChange({ ...draft, amount: e.target.value })} placeholder="9.99" /></label>
        <label className="bp-field">Currency<select value={draft.currency} onChange={(e) => onChange({ ...draft, currency: e.target.value })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="bp-field">Every<select value={draft.cadence} onChange={(e) => onChange({ ...draft, cadence: e.target.value === "yearly" ? "yearly" : "monthly" })}><option value="monthly">month</option><option value="yearly">year</option></select></label>
      </fieldset>
      <fieldset className="bp-form__row" disabled={saving}>
        <label className="bp-field">Renews on<input type="date" value={draft.renewsOn} onChange={(e) => onChange({ ...draft, renewsOn: e.target.value })} /></label>
        <label className="bp-field">Reminder (days before)<input inputMode="numeric" value={draft.remind} onChange={(e) => onChange({ ...draft, remind: e.target.value })} /></label>
        <label className="bp-field">Cancel page<input value={draft.cancelUrl} onChange={(e) => onChange({ ...draft, cancelUrl: e.target.value })} placeholder="https://" /></label>
      </fieldset>
      {error ? <p className="bp-error" role="alert">{error}</p> : null}
      <div className="bp-form__actions">
        <button type="button" className="bp-btn bp-btn--quiet" disabled={saving} onClick={onCancel}>Cancel</button>
        <button type="submit" className="bp-btn bp-btn--primary" disabled={saving}>{saving ? "Saving…" : draft.id ? "Save" : "Add"}</button>
      </div>
    </form>
  );
}
