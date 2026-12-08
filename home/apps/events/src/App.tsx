import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import icon from "../../../system/icons/events.png";
import { appDb, day, errorText, findAll, str, type Row } from "./db";
import { groupEvents, monthDay, todayLocal, type EventItem } from "./model";

const TABLE = "events";

function toEvent(row: Row): EventItem | null {
  const id = str(row.id);
  const date = day(row.date);
  if (!id || !str(row.title) || !date) return null;
  const time = /^\d{2}:\d{2}$/.test(str(row.time)) ? str(row.time) : "";
  return { id, title: str(row.title), date, time, place: str(row.place), notes: str(row.notes) };
}

type Draft = Omit<EventItem, "id"> & { id: string | null };
const blank = (today: string): Draft => ({ id: null, title: "", date: today, time: "", place: "", notes: "" });

function when(event: EventItem, today: string): string {
  const weekday = new Date(`${event.date}T00:00:00Z`).toLocaleString(undefined, { weekday: "short", timeZone: "UTC" });
  return [event.date === today ? "Today" : weekday, event.time].filter(Boolean).join(" ");
}

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<Draft | null>(null);

  const reload = useCallback(async () => {
    try {
      setEvents((await findAll(TABLE, { date: "asc" })).map(toEvent).filter((e): e is EventItem => e !== null));
      setState("ready");
    } catch (error: unknown) {
      console.warn("[events] load failed:", errorText(error));
      setState("error");
    }
  }, []);
  useEffect(() => {
    void reload();
    const unsubscribe = appDb()?.onChange?.(TABLE, () => void reload());
    return () => unsubscribe?.();
  }, [reload]);

  const groups = useMemo(() => groupEvents(events, today), [events, today]);
  const todays = events.filter((event) => event.date === today);

  async function run(work: () => Promise<unknown>) {
    try {
      await work();
      await reload();
    } catch (error: unknown) {
      console.warn("[events] update failed:", errorText(error));
      setState("error");
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return;
    const db = appDb();
    const { id, ...rest } = draft;
    const payload = { title: rest.title.trim().slice(0, 160), date: rest.date, time: rest.time, place: rest.place.slice(0, 160), notes: rest.notes.slice(0, 2000) };
    void run(async () => {
      if (!db) return;
      if (id) await db.update(TABLE, id, payload);
      else await db.insert(TABLE, payload);
      setDraft(null);
    });
  }

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>Events</h1>
        <span className="bp-header__sub">Added by you</span>
        <span className="bp-header__spacer" />
        <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft(blank(today))}>New event</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" ? <p className="bp-error" role="alert">Couldn't load or save events. Try again.</p> : null}
          {draft ? (
            <form className="bp-card bp-form" onSubmit={save} aria-label={draft.id ? "Edit event" : "New event"}>
              <div className="bp-form__row">
                <label className="bp-field">What<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
                <label className="bp-field">Date<input type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} /></label>
                <label className="bp-field">Time<input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} /></label>
                <label className="bp-field">Where<input value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} /></label>
              </div>
              <label className="bp-field">Notes<textarea rows={2} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
              <div className="bp-form__actions">
                {draft.id ? <button type="button" className="bp-btn bp-btn--quiet" onClick={() => void run(async () => { await appDb()?.delete(TABLE, draft.id!); setDraft(null); })}>Delete</button> : null}
                <button type="button" className="bp-btn bp-btn--quiet" onClick={() => setDraft(null)}>Cancel</button>
                <button type="submit" className="bp-btn bp-btn--primary">{draft.id ? "Save" : "Add"}</button>
              </div>
            </form>
          ) : null}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : groups.length === 0 ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>Nothing coming up</h2>
              <p>Add plans, tickets and bookings, and they line up here by week.</p>
              <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft(blank(today))}>Add an event</button>
            </div>
          ) : groups.map((group) => (
            <section key={group.label} className="events-group">
              <h2 className="bp-label">{group.label}</h2>
              <div className="bp-list">
                {group.items.map((event) => {
                  const md = monthDay(event.date);
                  return (
                    <button type="button" key={event.id} className="bp-card bp-item events-item" onClick={() => setDraft({ ...event })}>
                      <span className={`bp-date${event.date === today ? " bp-date--now" : ""}`}><small>{md.month}</small><strong>{md.day}</strong></span>
                      <span className="bp-item__text">
                        <span className="bp-item__title">{event.title}</span>
                        <span className="bp-item__sub">{[when(event, today), event.place].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="bp-chip">Added by you</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </main>
        <aside className="bp-aside" aria-label="Today">
          <h2 className="bp-label">Today</h2>
          {todays.length === 0 ? <p className="bp-muted">Nothing planned today.</p> : todays.map((event) => (
            <div key={event.id} className="events-today"><strong>{event.time || "All day"}</strong> {event.title}</div>
          ))}
          <p className="bp-note">Connect Gmail and Calendar in Brain to find tickets and bookings that aren't in your calendar yet.</p>
        </aside>
      </div>
    </div>
  );
}
