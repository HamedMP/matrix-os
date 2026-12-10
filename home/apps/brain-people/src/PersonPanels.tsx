import type { FormEvent } from "react";
import { initials, lastContactLabel, rhythmLabel, type Person } from "./model";

export type PersonDraft = Omit<Person, "id"> & { id: string | null };

const RHYTHMS: Array<[string, number | null]> = [["When it comes up", null], ["Daily", 1], ["Weekly", 7], ["Every 2 weeks", 14], ["Monthly", 30], ["Every 3 months", 90], ["Yearly", 365]];

export function birthdayLabel(birthday: string): string {
  if (!birthday) return "—";
  const date = new Date(`2000-${birthday}T00:00:00Z`);
  return `${date.getUTCDate()} ${date.toLocaleString(undefined, { month: "short", timeZone: "UTC" })}`;
}

interface FormProps { draft: PersonDraft; onChange(next: PersonDraft): void; onSubmit(event: FormEvent): void; onCancel(): void }

export function PersonForm({ draft, onChange, onSubmit, onCancel }: FormProps) {
  return (
    <form className="bp-card bp-form" onSubmit={onSubmit} aria-label={draft.id ? "Edit person" : "Add person"}>
      <div className="bp-form__row">
        <label className="bp-field">Name<input value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></label>
        <label className="bp-field">Relation<input value={draft.relation} onChange={(e) => onChange({ ...draft, relation: e.target.value })} placeholder="Friend" /></label>
        <label className="bp-field">Since<input value={draft.since} onChange={(e) => onChange({ ...draft, since: e.target.value })} placeholder="2019" /></label>
      </div>
      <div className="bp-form__row">
        <label className="bp-field">Last talked<input type="date" value={draft.lastContactOn ?? ""} onChange={(e) => onChange({ ...draft, lastContactOn: e.target.value || null })} /></label>
        <label className="bp-field">How<input value={draft.lastContactChannel} onChange={(e) => onChange({ ...draft, lastContactChannel: e.target.value })} placeholder="Call, Telegram…" /></label>
        <label className="bp-field">Rhythm<select value={String(draft.rhythmDays ?? "")} onChange={(e) => onChange({ ...draft, rhythmDays: e.target.value ? Number(e.target.value) : null })}>
          {RHYTHMS.map(([label, days]) => <option key={label} value={days ?? ""}>{label}</option>)}</select></label>
        <label className="bp-field">Birthday<input type="date" value={draft.birthday ? `2000-${draft.birthday}` : ""} onChange={(e) => onChange({ ...draft, birthday: e.target.value ? e.target.value.slice(5) : "" })} /></label>
      </div>
      <label className="bp-field">Notes<textarea rows={3} value={draft.notes} onChange={(e) => onChange({ ...draft, notes: e.target.value })} /></label>
      <div className="bp-form__actions">
        <button type="button" className="bp-btn bp-btn--quiet" onClick={onCancel}>Cancel</button>
        <button type="submit" className="bp-btn bp-btn--primary">{draft.id ? "Save" : "Add"}</button>
      </div>
    </form>
  );
}

interface DetailProps {
  person: Person;
  people: readonly Person[];
  today: string;
  mergeAvailable: boolean;
  mergeWith: string;
  merging: boolean;
  mergeError: string;
  onMergeWith(id: string): void;
  onMerge(): void;
  onEdit(): void;
  onDelete(): void;
}

/** The detail pane (Figma D2). Merge is available through the atomic app bridge. */
export function PersonDetail({ person, people, today, mergeAvailable, mergeWith, merging, mergeError, onMergeWith, onMerge, onEdit, onDelete }: DetailProps) {
  const others = people.filter(entry => entry.id !== person.id);
  return (
    <div className="people-detail">
      <div className="people-detail__head">
        <span className="bp-avatar people-detail__avatar">{initials(person.name)}</span>
        <div><h2>{person.name}</h2><span className="bp-muted">{[person.relation, person.since && `since ${person.since}`].filter(Boolean).join(" · ") || "—"}</span></div>
      </div>
      <dl className="people-facts">
        <dt>Last talked</dt><dd>{lastContactLabel(person.lastContactOn, today)}{person.lastContactChannel ? `, ${person.lastContactChannel}` : ""}</dd>
        <dt>Birthday</dt><dd>{birthdayLabel(person.birthday)}</dd>
        <dt>Rhythm</dt><dd>{rhythmLabel(person.rhythmDays)}</dd>
      </dl>
      <h3 className="bp-label">Notes</h3>
      <p className="people-notes">{person.notes || <span className="bp-muted">No notes yet.</span>}</p>
      <div className="people-actions">
        <button type="button" className="bp-btn" disabled={merging} onClick={onEdit}>Edit</button>
        <button type="button" className="bp-btn bp-btn--quiet" disabled={merging} onClick={onDelete}>Delete</button>
      </div>
      {others.length > 0 && (mergeAvailable ? (
        <div className="people-merge">
          <label className="bp-field">Same person as…<select value={mergeWith} disabled={merging} onChange={(event) => onMergeWith(event.target.value)}>
            <option value="">Choose a duplicate</option>
            {others.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select></label>
          <button type="button" className="bp-btn" disabled={merging || !mergeWith} onClick={onMerge}>Merge into {person.name.split(" ")[0]}</button>
        </div>
      ) : <p className="bp-muted">Merging is temporarily unavailable.</p>)}
      {mergeError && <p className="bp-error" role="alert">{mergeError}</p>}
    </div>
  );
}
