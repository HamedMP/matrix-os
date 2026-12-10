import type { FormEvent } from "react";
import { reminderInstants, type DateKind, type ImportantDate, type ReminderToggles } from "./model";

export const KINDS: Array<[DateKind, string]> = [["birthday", "Birthday"], ["anniversary", "Anniversary"], ["expiry", "Expires"], ["other", "Other date"]];

export interface Draft { id: string | null; name: string; kind: DateKind; date: string; knowsYear: boolean; note: string }

interface FormProps { draft: Draft; removed: boolean; disabled: boolean; onChange(next: Draft): void; onSubmit(event: FormEvent): void; onCancel(): void }

export function DateForm({ draft, removed, disabled, onChange, onSubmit, onCancel }: FormProps) {
  return (
    <form className="bp-card bp-form" onSubmit={onSubmit} aria-label={draft.id ? "Edit date" : "Add date"}>
      <fieldset className="bday-editor-fields" disabled={disabled}>
        <div className="bp-form__row">
          <label className="bp-field">Who or what<input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></label>
          <label className="bp-field">Kind<select value={draft.kind} onChange={(e) => onChange({ ...draft, kind: e.target.value as DateKind })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="bp-field">Date<input type="date" value={draft.date} onChange={(e) => onChange({ ...draft, date: e.target.value })} /></label>
        </div>
        <label className="bday-check"><input type="checkbox" checked={draft.knowsYear} onChange={(e) => onChange({ ...draft, knowsYear: e.target.checked })} /> The year is right (shows age or years)</label>
        <label className="bp-field">Note<input value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} placeholder="housemate · call on the day" /></label>
        <div className="bp-form__actions">
          <button type="button" className="bp-btn bp-btn--quiet" onClick={onCancel}>Cancel</button>
          <button type="submit" className="bp-btn bp-btn--primary">{removed ? "Save a copy" : draft.id ? "Save" : "Add"}</button>
        </div>
      </fieldset>
    </form>
  );
}

const TOGGLES = [["twoWeeks", "2 weeks before"], ["twoDays", "2 days before"], ["onDay", "On the day, 09:00"]] as const;

interface PanelProps {
  item: ImportantDate;
  next: string;
  timeZone: string;
  disabled: boolean;
  onReminder(key: keyof ReminderToggles, value: boolean): void;
  giftsAvailable: boolean;
  gift: string;
  setGift(value: string): void;
  onGiftChange(action: GiftChange): void;
  onEdit(): void;
  onDelete(): void;
}

export type GiftChange = { kind: "add" | "remove"; idea: string };

/** Per-date reminder toggles (stored; delivered once Brain reminders are on) and gift ideas (Figma D4). */
export function ReminderPanel({ item, next, timeZone, disabled, onReminder, giftsAvailable, gift, setGift, onGiftChange, onEdit, onDelete }: PanelProps) {
  const upcoming = reminderInstants(next, item.reminders, timeZone);
  const addGift = (event: FormEvent) => {
    event.preventDefault();
    const idea = gift.trim().slice(0, 200);
    if (disabled || !idea || item.giftIdeas.length >= 20) return;
    onGiftChange({ kind: "add", idea });
  };
  return (
    <>
      <h2 className="bp-label">Remind me · {item.name}</h2>
      {TOGGLES.map(([key, text]) => (
        <label key={key} className="bday-toggle">{text}<input type="checkbox" role="switch" checked={item.reminders[key]} disabled={disabled} onChange={(e) => onReminder(key, e.target.checked)} /></label>
      ))}
      <p className="bp-note">Reminder delivery is unavailable.</p>
      {upcoming.length > 0 && <p className="bp-note">Preferred times · {upcoming.map((r) => new Date(r.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })).join(" · ")}</p>}
      <h2 className="bp-label bday-gifts-label">Gift ideas</h2>
      {item.giftIdeas.length === 0 ? <p className="bp-muted">No ideas yet.</p> : (
        <ul className="bday-gifts">{item.giftIdeas.map((idea) => (
          <li key={idea}>
            <span>{idea.trim() ? idea : "Blank idea"}</span>
            {giftsAvailable && <button type="button" className="bp-btn bp-btn--quiet" aria-label={`Remove ${idea.trim() ? idea : "blank idea"}`} disabled={disabled} onClick={() => onGiftChange({ kind: "remove", idea })}>×</button>}
          </li>
        ))}</ul>
      )}
      {giftsAvailable ? <form className="bday-gift-form" onSubmit={addGift}>
        <input value={gift} disabled={disabled} maxLength={200} onChange={(e) => setGift(e.target.value)} placeholder="Add a gift idea" aria-label="Gift idea" />
        <button type="submit" className="bp-btn" disabled={disabled || !gift.trim() || item.giftIdeas.length >= 20}>Add idea</button>
      </form> : <p className="bp-muted">Gift idea editing is unavailable.</p>}
      <div className="people-actions">
        <button type="button" className="bp-btn" disabled={disabled} onClick={onEdit}>Edit</button>
        <button type="button" className="bp-btn bp-btn--quiet" disabled={disabled} onClick={onDelete}>Delete</button>
      </div>
    </>
  );
}
