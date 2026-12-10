import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import icon from "../../../system/icons/brain-people.png";
import { appDb, day, errorText, findAll, num, personSnapshot, str, type Row } from "./db";
import { initials, isOverdue, lastContactLabel, nudges, rhythmLabel, todayLocal, type Person } from "./model";
import { birthdayLabel, PersonDetail, PersonForm, type PersonDraft } from "./PersonPanels";

const TABLE = "people";

function toPerson(row: Row): Person | null {
  const id = str(row.id);
  if (!id || !str(row.name)) return null;
  const rhythm = num(row.rhythm_days, 0);
  return {
    id, name: str(row.name), relation: str(row.relation), lastContactOn: day(row.last_contact_on), lastContactChannel: str(row.last_contact_channel),
    rhythmDays: rhythm > 0 ? Math.round(rhythm) : null, birthday: /^\d{2}-\d{2}$/.test(str(row.birthday)) ? str(row.birthday) : "", since: str(row.since), notes: str(row.notes),
  };
}

const toRow = (person: Omit<Person, "id">) => ({
  name: person.name.trim().slice(0, 120), relation: person.relation.slice(0, 60), last_contact_on: person.lastContactOn, last_contact_channel: person.lastContactChannel.slice(0, 40),
  rhythm_days: person.rhythmDays, birthday: person.birthday, since: person.since.slice(0, 20), notes: person.notes.slice(0, 4000),
});

const blank = (): PersonDraft => ({ id: null, name: "", relation: "", lastContactOn: null, lastContactChannel: "", rhythmDays: null, birthday: "", since: "", notes: "" });

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const [rows, setRows] = useState<Row[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PersonDraft | null>(null);
  const [mergeAvailable, setMergeAvailable] = useState(false);
  const [mergeWith, setMergeWith] = useState("");
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const mergeInFlight = useRef(false);

  const reload = useCallback(async () => {
    try {
      setRows(await findAll(TABLE, { name: "asc" }));
      setState("ready");
    } catch (error: unknown) {
      console.warn("[people] load failed:", errorText(error));
      setState("error");
    }
  }, []);
  useEffect(() => {
    void reload();
    const unsubscribe = appDb()?.onChange?.(TABLE, () => void reload());
    return () => unsubscribe?.();
  }, [reload]);

  useEffect(() => {
    const db = appDb();
    if (!db?.mergePeople || !db.personalWritesAvailable) return;
    let active = true;
    void db.personalWritesAvailable().then(available => {
      if (active) setMergeAvailable(available);
    }).catch((failure: unknown) => {
      console.warn("[people] merge availability check failed:", errorText(failure));
    });
    return () => { active = false; };
  }, []);

  const people = useMemo(() => rows.map(toPerson).filter((person): person is Person => person !== null), [rows]);
  const selected = people.find((p) => p.id === selectedId) ?? null;
  const reachOut = useMemo(() => nudges(people, today), [people, today]);

  async function run(work: () => Promise<unknown>) {
    try {
      await work();
      await reload();
    } catch (error: unknown) {
      console.warn("[people] update failed:", errorText(error));
      setState("error");
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.name.trim()) return;
    const db = appDb();
    const { id, ...person } = draft;
    void run(async () => {
      if (!db) return;
      if (id) await db.update(TABLE, id, toRow(person));
      else setSelectedId((await db.insert(TABLE, toRow(person))).id);
      setDraft(null);
    });
  }

  async function merge() {
    const db = appDb();
    if (!mergeAvailable || !db?.mergePeople || mergeInFlight.current || selectedId === mergeWith) return;
    const keepRow = rows.find(row => row.id === selectedId);
    const duplicateRow = rows.find(row => row.id === mergeWith);
    const keep = keepRow && personSnapshot(keepRow);
    const duplicate = duplicateRow && personSnapshot(duplicateRow);
    if (!keep || !duplicate) {
      setMergeError("Couldn't review both records. Reload People and try again.");
      return;
    }
    mergeInFlight.current = true;
    setMerging(true);
    setMergeError("");
    try {
      const result = await db.mergePeople({ keep, duplicate });
      if (!result.ok && result.reason === "notes_too_long") {
        setMergeError("The combined notes are too long. Shorten either note and try again.");
        return;
      }
      setMergeWith("");
      if (result.ok) {
        setRows(current => current.filter(row => row.id !== result.removedId).map(row => row.id === result.person.id ? { ...row, ...result.person } : row));
      } else {
        setMergeError("A person changed. Review the refreshed entries before merging again.");
      }
      await reload();
    } catch (failure: unknown) {
      console.warn("[people] merge failed:", errorText(failure));
      setMergeError("Couldn't confirm the merge. Check both entries before trying again.");
      setMergeWith("");
      await reload();
    } finally {
      mergeInFlight.current = false;
      setMerging(false);
    }
  }

  function choosePerson(id: string) {
    setSelectedId(id);
    setMergeWith("");
    setMergeError("");
  }

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>People</h1>
        <span className="bp-header__sub">{people.length === 1 ? "1 person" : `${people.length} people`} · added by you</span>
        <span className="bp-header__spacer" />
        <button type="button" className="bp-btn" onClick={() => setDraft(blank())}>Add person</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" ? <p className="bp-error" role="alert">Couldn't load or save People. Try again.</p> : null}
          {draft ? <PersonForm draft={draft} onChange={setDraft} onSubmit={save} onCancel={() => setDraft(null)} /> : null}
          {reachOut.length > 0 ? (
            <section className="people-nudges" aria-label="Reach out">
              {reachOut.map((p) => (
                <div key={p.id} className="bp-card people-nudge">
                  <span className="bp-avatar people-nudge__avatar">{initials(p.name)}</span>
                  <strong>Reach out to {p.name.split(" ")[0]}</strong>
                  <span className="bp-muted">{lastContactLabel(p.lastContactOn, today).replace(" ago", "")} since you talked</span>
                  <button type="button" className="bp-btn" onClick={() => void run(async () => appDb()?.update(TABLE, p.id, { last_contact_on: today }))}>Talked today</button>
                </div>
              ))}
            </section>
          ) : null}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : people.length === 0 ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>No people yet</h2>
              <p>Add the people who matter, how often you want to talk, and Matrix nudges you when it's been a while.</p>
              <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft(blank())}>Add a person</button>
            </div>
          ) : (
            <div className="bp-card">
              <table className="bp-table">
                <thead><tr><th>Name</th><th>Relation</th><th>Last contact</th><th>Rhythm</th><th>Next</th></tr></thead>
                <tbody>
                  {people.map((p) => {
                    const overdue = isOverdue(p, today);
                    return (
                      <tr key={p.id} aria-selected={p.id === selectedId}>
                        <td><button type="button" className="people-name" disabled={merging} onClick={() => choosePerson(p.id)}><span className="bp-avatar">{initials(p.name)}</span>{p.name}</button></td>
                        <td className="bp-muted">{p.relation || "—"}</td>
                        <td>{overdue ? <span className="bp-chip bp-chip--warn">{lastContactLabel(p.lastContactOn, today)}</span> : lastContactLabel(p.lastContactOn, today)}</td>
                        <td className="bp-muted">{rhythmLabel(p.rhythmDays)}</td>
                        <td>{overdue ? "Overdue" : p.birthday ? `Birthday ${birthdayLabel(p.birthday)}` : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="bp-note">Connect Gmail and Contacts in Brain to find people automatically.</p>
        </main>
        <aside className="bp-aside" aria-label="Person details">
          {selected ? (
            <PersonDetail person={selected} people={people} today={today} mergeAvailable={mergeAvailable} mergeWith={mergeWith}
              merging={merging} mergeError={mergeError} onMergeWith={setMergeWith} onMerge={() => { void merge(); }}
              onEdit={() => setDraft({ ...selected })} onDelete={() => void run(async () => { await appDb()?.delete(TABLE, selected.id); setSelectedId(null); })} />
          ) : <p className="bp-muted">Choose someone to see when you last talked, their birthday and your notes.</p>}
        </aside>
      </div>
    </div>
  );
}
