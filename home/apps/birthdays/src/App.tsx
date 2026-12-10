import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import icon from "../../../system/icons/birthdays.png";
import { appDb, errorText, findAll, num, str, type Row } from "./db";
import { daysUntil, nextOccurrence, todayLocal, turnsAge, type DateKind, type ImportantDate, type ReminderToggles } from "./model";
import { DateForm, KINDS, ReminderPanel, type Draft } from "./DatePanels";

const TABLE = "dates";
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

function toDate(row: Row): ImportantDate | null {
  const id = str(row.id);
  const month = Math.round(num(row.month));
  const dayOfMonth = Math.round(num(row.day));
  if (!id || !str(row.name) || month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return null;
  const kind = KINDS.some(([k]) => k === row.kind) ? (row.kind as DateKind) : "other";
  const year = num(row.year, 0);
  const gifts = Array.isArray(row.gift_ideas) ? [...new Set(row.gift_ideas.filter((g): g is string => typeof g === "string"))].slice(0, 20) : [];
  return {
    id, name: str(row.name), kind, month, day: dayOfMonth, year: year > 1900 ? Math.round(year) : null, note: str(row.note), giftIdeas: gifts,
    reminders: { twoWeeks: row.remind_two_weeks !== false, twoDays: row.remind_two_days !== false, onDay: row.remind_on_day !== false },
  };
}

const blank = (): Draft => ({ id: null, name: "", kind: "birthday", date: "", knowsYear: false, note: "" });

function label(occurrence: string): { month: string; day: string; long: string } {
  const date = new Date(`${occurrence}T00:00:00Z`);
  const month = date.toLocaleString(undefined, { month: "short", timeZone: "UTC" });
  return { month: month.toUpperCase(), day: String(date.getUTCDate()), long: date.toLocaleString(undefined, { month: "long", timeZone: "UTC" }) };
}

function subtitle(item: ImportantDate, occurrence: string): string {
  const age = turnsAge(item.year, occurrence);
  if (item.kind === "birthday") return [age !== null ? `Turns ${age}` : null, item.note].filter(Boolean).join(" · ") || "Birthday";
  if (item.kind === "anniversary") return [age !== null ? `${age} ${age === 1 ? "year" : "years"}` : null, item.note].filter(Boolean).join(" · ") || "Anniversary";
  return item.note || KINDS.find(([k]) => k === item.kind)?.[1] || "";
}

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const [items, setItems] = useState<ImportantDate[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const writing = useRef(false);

  const reload = useCallback(async () => {
    try {
      if (!appDb()) throw new Error("Date storage unavailable");
      setItems((await findAll(TABLE)).map(toDate).filter((d): d is ImportantDate => d !== null));
      setState("ready");
    } catch (error: unknown) {
      console.warn("[birthdays] load failed:", errorText(error));
      setState("error");
    }
  }, []);
  useEffect(() => {
    void reload();
    const unsubscribe = appDb()?.onChange?.(TABLE, () => void reload());
    return () => unsubscribe?.();
  }, [reload]);

  const rows = useMemo(() => items.map((item) => ({ item, next: nextOccurrence(item.month, item.day, today) })).sort((a, b) => a.next.localeCompare(b.next)), [items, today]);
  const birthdays = rows.filter((row) => row.item.kind === "birthday");
  const others = rows.filter((row) => row.item.kind !== "birthday");
  const byMonth = useMemo(() => {
    const groups = new Map<string, typeof birthdays>();
    for (const row of birthdays) groups.set(label(row.next).long, [...(groups.get(label(row.next).long) ?? []), row]);
    return [...groups.entries()];
  }, [birthdays]);
  const selected = rows.find((row) => row.item.id === selectedId) ?? rows[0] ?? null;

  async function run(work: () => Promise<void>): Promise<boolean> {
    if (writing.current) return false;
    writing.current = true;
    setSaving(true);
    setSaveError(false);
    try {
      await work();
      await reload();
      return true;
    } catch (error: unknown) {
      console.warn("[birthdays] update failed:", errorText(error));
      setSaveError(true);
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return;
    const payload = {
      name: draft.name.trim().slice(0, 120), kind: draft.kind, month: Number(draft.date.slice(5, 7)), day: Number(draft.date.slice(8, 10)),
      year: draft.knowsYear ? Number(draft.date.slice(0, 4)) : null, note: draft.note.slice(0, 500),
    };
    const db = appDb();
    void run(async () => {
      if (!db) throw new Error("Date storage unavailable");
      if (draft.id) {
        if (!(await db.update(TABLE, draft.id, payload)).ok) throw new Error("Date update refused");
      } else {
        const inserted = await db.insert(TABLE, { ...payload, gift_ideas: [], remind_two_weeks: true, remind_two_days: true, remind_on_day: true });
        if (!inserted.id) throw new Error("Date insert refused");
        setSelectedId(inserted.id);
      }
      setDraft(null);
    });
  }

  function updateDate(id: string, patch: Row) {
    return run(async () => {
      if (!(await appDb()?.update(TABLE, id, patch))?.ok) throw new Error("Date update refused");
    });
  }

  const setReminder = (item: ImportantDate, key: keyof ReminderToggles, value: boolean) => {
    const column = key === "twoWeeks" ? "remind_two_weeks" : key === "twoDays" ? "remind_two_days" : "remind_on_day";
    void updateDate(item.id, { [column]: value });
  };

  const card = ({ item, next }: { item: ImportantDate; next: string }) => {
    const until = daysUntil(next, today);
    const l = label(next);
    const active = item.id === selected?.item.id;
    const initials = item.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    return (
      <button type="button" key={item.id} className={`bp-card bp-item bday-item${active ? " bday-item--selected" : ""}`}
        aria-pressed={active} disabled={saving} onClick={() => { setSelectedId(item.id); setSaveError(false); }}>
        <span className={`bp-date${until <= 14 ? " bp-date--now" : ""}`}><small>{l.month}</small><strong>{l.day}</strong></span>
        <span className="bp-avatar bday-avatar" aria-hidden="true">{initials}</span>
        <span className="bp-item__text">
          <span className="bp-item__title">{item.name}</span>
          <span className="bp-item__sub">{subtitle(item, next)}</span>
          {item.giftIdeas[0] ? <span className="bday-gift">Gift idea: {item.giftIdeas[0]}</span> : null}
        </span>
        {until <= 30 ? <span className="bp-chip bp-chip--warn">{until === 0 ? "Today" : `In ${until} days`}</span> : null}
        <span className="bday-row-action">{item.kind === "birthday" && until <= 14 ? "Plan gift" : "Remind me"}</span>
      </button>
    );
  };

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>Birthdays &amp; dates</h1>
        <span className="bp-header__sub">{birthdays.length} {birthdays.length === 1 ? "birthday" : "birthdays"} · {others.length} {others.length === 1 ? "date" : "dates"}</span>
        <span className="bp-header__spacer" />
        <button type="button" className="bp-btn" disabled={saving} onClick={() => setDraft(blank())}>Add date</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" && <p className="bp-error" role="alert">Couldn't load dates.{" "}<button type="button" className="bp-btn" onClick={() => { void reload(); }}>Retry</button></p>}
          {saveError && <p className="bp-error" role="alert">Couldn't save dates. Try again.</p>}
          {draft && <DateForm draft={draft} disabled={saving} onChange={setDraft} onSubmit={save} onCancel={() => setDraft(null)} />}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : rows.length === 0 && state === "ready" ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>No dates yet</h2>
              <p>Add birthdays, anniversaries and expiry dates and keep them in one place.</p>
              <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft(blank())}>Add a date</button>
            </div>
          ) : (
            <>
              {byMonth.map(([month, list]) => (
                <section key={month} className="bday-group"><h2 className="bp-label">{month}</h2><div className="bp-list">{list.map(card)}</div></section>
              ))}
              {others.length > 0 ? <section className="bday-group"><h2 className="bp-label">Dates</h2><div className="bp-list">{others.map(card)}</div></section> : null}
            </>
          )}
        </main>
        <aside className="bp-aside bday-aside" aria-label="Reminders">
          {selected ? (
            <ReminderPanel key={selected.item.id} item={selected.item} next={selected.next} timeZone={TIME_ZONE} disabled={saving}
              onReminder={(key, value) => setReminder(selected.item, key, value)}
              onGifts={(gifts) => updateDate(selected.item.id, { gift_ideas: gifts })}
              onEdit={() => setDraft({ id: selected.item.id, name: selected.item.name, kind: selected.item.kind, date: `${selected.item.year ?? today.slice(0, 4)}-${String(selected.item.month).padStart(2, "0")}-${String(selected.item.day).padStart(2, "0")}`, knowsYear: selected.item.year !== null, note: selected.item.note })}
              onDelete={() => void run(async () => {
                if (!(await appDb()?.delete(TABLE, selected.item.id))?.ok) throw new Error("Date delete refused");
                setSelectedId(null);
              })} />
          ) : <p className="bp-muted">Choose a date to set its reminders and gift ideas.</p>}
        </aside>
      </div>
    </div>
  );
}
