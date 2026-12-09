import { useState, type FormEvent } from "react";
import { reminderInstants, type DateKind, type ImportantDate, type ReminderToggles } from "./model";

export const KINDS: Array<[DateKind, string]> = [["birthday", "Birthday"], ["anniversary", "Anniversary"], ["expiry", "Expires"], ["other", "Other date"]];

export interface Draft { id: string | null; name: string; kind: DateKind; date: string; knowsYear: boolean; note: string }

interface FormProps { draft: Draft; onChange(next: Draft): void; onSubmit(event: FormEvent): void; onCancel(): void }

export function DateForm({ draft, onChange, onSubmit, onCancel }: FormProps) {
  return (
    <form className="bp-card bp-form" onSubmit={onSubmit} aria-label={draft.id ? "Edit date" : "Add date"}>
      <div className="bp-form__row">
        <label className="bp-field">Who or what<input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></label>
        <label className="bp-field">Kind<select value={draft.kind} onChange={(e) => onChange({ ...draft, kind: e.target.value as DateKind })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="bp-field">Date<input type="date" value={draft.date} onChange={(e) => onChange({ ...draft, date: e.target.value })} /></label>
      </div>
      <label className="bday-check"><input type="checkbox" checked={draft.knowsYear} onChange={(e) => onChange({ ...draft, knowsYear: e.target.checked })} /> The year is right (shows age or years)</label>
      <label className="bp-field">Note<input value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} placeholder="housemate · call on the day" /></label>
      <div className="bp-form__actions">
        <button type="button" className="bp-btn bp-btn--quiet" onClick={onCancel}>Cancel</button>
        <button type="submit" className="bp-btn bp-btn--primary">{draft.id ? "Save" : "Add"}</button>
      </div>
    </form>
  );
}

const TOGGLES = [["twoWeeks", "2 weeks before"], ["twoDays", "2 days before"], ["onDay", "On the day, 09:00"]] as const;

interface PanelProps {
  item: ImportantDate;
  next: string;
  timeZone: string;
  onReminder(key: keyof ReminderToggles, value: boolean): void;
  onGifts(gifts: string[]): void;
  onEdit(): void;
  onDelete(): void;
}

/** Per-date reminder toggles (stored; delivered once Brain reminders are on) and gift ideas (Figma D4). */
export function ReminderPanel({ item, next, timeZone, onReminder, onGifts, onEdit, onDelete }: PanelProps) {
  const [gift, setGift] = useState("");
  const upcoming = reminderInstants(next, item.reminders, timeZone);
  const addGift = (event: FormEvent) => {
    event.preventDefault();
    const idea = gift.trim().slice(0, 200);
    if (!idea || item.giftIdeas.includes(idea)) return;
    setGift("");
    onGifts([...item.giftIdeas, idea].slice(0, 20));
  };
  return (
    <>
      <h2 className="bp-label">Remind me · {item.name}</h2>
      {TOGGLES.map(([key, text]) => (
        <label key={key} className="bday-toggle">{text}<input type="checkbox" role="switch" checked={item.reminders[key]} onChange={(e) => onReminder(key, e.target.checked)} /></label>
      ))}
      <p className="bp-note">{upcoming.length ? `Next: ${upcoming.map((r) => new Date(r.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })).join(" · ")}` : "No reminders for this date."}</p>
      <h2 className="bp-label bday-gifts-label">Gift ideas</h2>
      {item.giftIdeas.length === 0 ? <p className="bp-muted">No ideas yet.</p> : (
        <ul className="bday-gifts">{item.giftIdeas.map((idea) => (
          <li key={idea}>{idea}<button type="button" className="bp-btn bp-btn--quiet" aria-label={`Remove ${idea}`} onClick={() => onGifts(item.giftIdeas.filter((other) => other !== idea))}>×</button></li>
        ))}</ul>
      )}
      <form className="bday-gift-form" onSubmit={addGift}>
        <input value={gift} onChange={(e) => setGift(e.target.value)} placeholder="Add a gift idea" aria-label="Gift idea" />
      </form>
      <div className="people-actions">
        <button type="button" className="bp-btn" onClick={onEdit}>Edit</button>
        <button type="button" className="bp-btn bp-btn--quiet" onClick={onDelete}>Delete</button>
      </div>
    </>
  );
}
