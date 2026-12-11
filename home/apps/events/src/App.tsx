import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import icon from "../../../system/icons/events.png";
import { appDb, day, errorText, findAll, str, type Row } from "./db";
import { groupEvents, monthDay, todayLocal, type EventItem } from "./model";
import { EventSources, type EventSource, type EventSourcesData } from "./EventSources";

const TABLE = "events";

function toEvent(row: Row): EventItem | null {
  const id = str(row.id);
  const date = day(row.date);
  if (!id || !str(row.title) || !date) return null;
  const time = /^\d{2}:\d{2}$/.test(str(row.time)) ? str(row.time) : "";
  return { id, title: str(row.title), date, time, place: str(row.place), notes: str(row.notes) };
}

type Draft = Omit<EventItem, "id"> & { id: string | null };
type VisibleEvent = EventItem & { source?: EventSource };
const blank = (today: string): Draft => ({ id: null, title: "", date: today, time: "", place: "", notes: "" });

function when(event: EventItem, today: string): string {
  const weekday = new Date(`${event.date}T00:00:00Z`).toLocaleString(undefined, { weekday: "short", timeZone: "UTC" });
  return [event.date === today ? "Today" : weekday, event.time].filter(Boolean).join(" ");
}

export default function App({ sources }: { sources?: EventSourcesData } = {}) {
  const today = useMemo(() => todayLocal(), []);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftError, setDraftError] = useState("");
  const [draftRemoved, setDraftRemoved] = useState(false);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [view, setView] = useState<"week" | "list">("list");

  const reload = useCallback(async () => {
    try {
      if (!appDb()) throw new Error("Event storage unavailable");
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

  const upcoming = useMemo<VisibleEvent[]>(() => [...events, ...(sources?.upcoming ?? [])], [events, sources]);
  const groups = useMemo(() => groupEvents(upcoming, today), [upcoming, today]);
  const visible = view === "week" ? groups.filter(group => group.label === "This week") : groups;
  const todays = upcoming.filter((event) => event.date === today);

  function openDraft(next: Draft | null) {
    setDraftError("");
    setDraftRemoved(false);
    setDraft(next);
  }

  async function run(work: () => Promise<"removed" | void>, failure: string) {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setDraftError("");
    try {
      const result = await work();
      if (result === "removed") {
        setDraftRemoved(true);
        setDraftError("This event was removed. Save a copy to keep your changes.");
      } else {
        openDraft(null);
      }
      await reload();
    } catch (error: unknown) {
      console.warn("[events] update failed:", errorText(error));
      setDraftError(failure);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return;
    const db = appDb();
    const id = draftRemoved ? null : draft.id;
    const payload = { title: draft.title.trim().slice(0, 160), date: draft.date, time: draft.time, place: draft.place.slice(0, 160), notes: draft.notes.slice(0, 2000) };
    void run(async () => {
      if (!db) throw new Error("Event storage unavailable");
      if (id) {
        if (!(await db.update(TABLE, id, payload)).ok) throw new Error("Event update refused");
        // The bridge acknowledges an UPDATE that matched zero rows. Verify the stored record before closing the draft.
        const stored = await db.findOne(TABLE, id);
        if (!stored) return "removed";
        if (stored.id !== id || Object.entries(payload).some(([field, value]) => stored[field] !== value)) {
          throw new Error("Event update could not be verified");
        }
      } else if (!(await db.insert(TABLE, payload)).id) {
        throw new Error("Event insert refused");
      }
    }, "Couldn't save this event. Try again.");
  }

  function remove(id: string) {
    void run(async () => {
      const result = await appDb()?.delete(TABLE, id);
      if (!result?.ok) throw new Error("Event delete refused");
    }, "Couldn't delete this event. Try again.");
  }

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>Events</h1>
        <span className="bp-header__sub">{sources ? "From Calendar, tickets in Mail and your notes" : "Added by you"}</span>
        <span className="bp-header__spacer" />
        <div className="events-view" role="group" aria-label="Event view">
          <button type="button" className={`bp-btn${view === "week" ? "" : " bp-btn--quiet"}`} aria-pressed={view === "week"} onClick={() => setView("week")}>Week</button>
          <button type="button" className={`bp-btn${view === "list" ? "" : " bp-btn--quiet"}`} aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
        </div>
        <button type="button" className="bp-btn bp-btn--primary" disabled={saving} onClick={() => openDraft(blank(today))}>New event</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" && <p className="bp-error" role="alert">Couldn't load events.{" "}<button type="button" className="bp-btn" onClick={() => { void reload(); }}>Retry</button></p>}
          {draft ? (
            <form className="bp-card bp-form" onSubmit={save} aria-label={draft.id ? "Edit event" : "New event"}>
              {draftError && <p className="bp-error" role="alert">{draftError}</p>}
              <fieldset className="events-editor-fields" disabled={saving}>
                <div className="bp-form__row">
                  <label className="bp-field">What<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
                  <label className="bp-field">Date<input type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} /></label>
                  <label className="bp-field">Time<input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} /></label>
                  <label className="bp-field">Where<input value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} /></label>
                </div>
                <label className="bp-field">Notes<textarea rows={2} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
                <div className="bp-form__actions">
                  {draft.id && !draftRemoved && <button type="button" className="bp-btn bp-btn--quiet" onClick={() => { if (draft.id) remove(draft.id); }}>Delete</button>}
                  <button type="button" className="bp-btn bp-btn--quiet" onClick={() => openDraft(null)}>Cancel</button>
                  <button type="submit" className="bp-btn bp-btn--primary">{draftRemoved ? "Save a copy" : draft.id ? "Save" : "Add"}</button>
                </div>
              </fieldset>
            </form>
          ) : null}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : visible.length === 0 && state === "ready" ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>{view === "week" ? "Nothing planned this week" : "Nothing coming up"}</h2>
              <p>Add plans, tickets and bookings, and they line up here by week.</p>
              <button type="button" className="bp-btn bp-btn--primary" disabled={saving} onClick={() => openDraft(blank(today))}>Add an event</button>
            </div>
          ) : visible.map((group) => (
            <section key={group.label} className="events-group">
              <h2 className="bp-label">{group.label}</h2>
              <div className="bp-list">
                {group.items.map((event) => {
                  const md = monthDay(event.date);
                  const source = event.source;
                  const content = (
                    <>
                      <span className={`bp-date${event.date === today ? " bp-date--now" : ""}`}><small>{md.month}</small><strong>{md.day}</strong></span>
                      <span className="bp-item__text">
                        <span className="bp-item__title">{event.title}</span>
                        <span className="bp-item__sub">{[when(event, today), event.place].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="bp-chip">{source ?? "Added by you"}</span>
                    </>
                  );
                  return source ? <article key={`${source}:${event.id}`} className="bp-card bp-item">{content}</article>
                    : <button type="button" key={`manual:${event.id}`} className="bp-card bp-item events-item" disabled={saving} onClick={() => openDraft({ ...event })}>{content}</button>;
                })}
              </div>
            </section>
          ))}
        </main>
        <aside className="bp-aside events-aside" aria-label="Event context">
          <EventSources sources={sources} />
          <section aria-label="Today">
            <h2 className="bp-label">Today</h2>
            {sources?.leaveBy ? <div className="events-today"><strong>Leave by {sources.leaveBy.time}</strong><p>{sources.leaveBy.detail}</p></div>
              : todays.length === 0 ? <p className="bp-muted">Nothing planned today.</p> : todays.map((event) => (
                <div key={`${event.source ?? "manual"}:${event.id}`} className="events-today"><strong>{event.time || "All day"}</strong> {event.title}</div>
              ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
