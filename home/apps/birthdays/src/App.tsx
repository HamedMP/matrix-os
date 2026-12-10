import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import icon from "../../../system/icons/birthdays.png";
import { appDb, errorText, findAll, num, str, type Row } from "./db";
import { daysUntil, nextOccurrence, todayLocal, turnsAge, type DateKind, type ImportantDate, type ReminderToggles } from "./model";
import { DateForm, KINDS, ReminderPanel, type Draft, type GiftChange } from "./DatePanels";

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
type GiftDraft = { dateId: string; text: string };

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

async function writeDatePatch(id: string, patch: Row): Promise<boolean> {
  const db = appDb();
  if (!db || !(await db.update(TABLE, id, patch)).ok) throw new Error("Date update refused");
  const stored = await db.findOne(TABLE, id);
  if (!stored) return false;
  if (stored.id !== id || Object.entries(patch).some(([field, value]) => stored[field] !== value)) {
    throw new Error("Date update could not be verified");
  }
  return true;
}

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const [dateRows, setDateRows] = useState<Row[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftRemoved, setDraftRemoved] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [giftsAvailable, setGiftsAvailable] = useState(false);
  const [giftDraft, setGiftDraft] = useState<GiftDraft | null>(null);
  const [giftError, setGiftError] = useState("");
  const writing = useRef(false);

  const reload = useCallback(async () => {
    try {
      if (!appDb()) throw new Error("Date storage unavailable");
      setDateRows(await findAll(TABLE));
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

  useEffect(() => {
    const db = appDb();
    if (!db?.updateBirthdayGiftIdeas || !db.personalWritesAvailable) return;
    let active = true;
    void db.personalWritesAvailable().then(available => {
      if (active) setGiftsAvailable(available === true);
    }).catch((failure: unknown) => {
      console.warn("[birthdays] gift editing availability check failed:", errorText(failure));
    });
    return () => { active = false; };
  }, []);

  const items = useMemo(() => dateRows.map(toDate).filter((item): item is ImportantDate => item !== null), [dateRows]);
  const rows = useMemo(() => items.map((item) => ({ item, next: nextOccurrence(item.month, item.day, today) })).sort((a, b) => a.next.localeCompare(b.next)), [items, today]);
  const birthdays = rows.filter((row) => row.item.kind === "birthday");
  const others = rows.filter((row) => row.item.kind !== "birthday");
  const byMonth = useMemo(() => {
    const groups = new Map<string, typeof birthdays>();
    for (const row of birthdays) groups.set(label(row.next).long, [...(groups.get(label(row.next).long) ?? []), row]);
    return [...groups.entries()];
  }, [birthdays]);
  const selected = rows.find((row) => row.item.id === selectedId) ?? rows[0] ?? null;
  const heldGift = giftDraft && giftDraft.dateId !== selected?.item.id ? giftDraft : null;

  function openDraft(next: Draft | null) {
    setDraftRemoved(false);
    setSaveError("");
    setDraft(next);
  }

  async function run(work: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setSaveError("");
    try {
      await work();
      await reload();
    } catch (error: unknown) {
      console.warn("[birthdays] update failed:", errorText(error));
      setSaveError("Couldn't save dates. Try again.");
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
    const id = draftRemoved ? null : draft.id;
    void run(async () => {
      if (!db) throw new Error("Date storage unavailable");
      if (id) {
        if (!(await writeDatePatch(id, payload))) {
          setDraftRemoved(true);
          setSaveError("This date was removed. Save a copy to keep your changes.");
          return;
        }
      } else {
        const inserted = await db.insert(TABLE, { ...payload, gift_ideas: [], remind_two_weeks: true, remind_two_days: true, remind_on_day: true });
        if (!inserted.id) throw new Error("Date insert refused");
        setSelectedId(inserted.id);
      }
      openDraft(null);
    });
  }

  function changeGift(dateId: string, change: GiftChange) {
    const db = appDb();
    if (!giftsAvailable || !db?.updateBirthdayGiftIdeas || writing.current || heldGift) return;
    const expected = dateRows.find(row => row.id === dateId)?.gift_ideas;
    if (expected !== null && (!Array.isArray(expected) || !expected.every(idea => typeof idea === "string"))) {
      setGiftError("Couldn't read the stored ideas. Refresh this date before trying again.");
      return;
    }
    const current = expected ?? [];
    if (change.kind === "add" && current.includes(change.idea)) {
      setGiftDraft(null);
      setGiftError("");
      return;
    }
    const next = change.kind === "add" ? [...current, change.idea] : current.filter(idea => idea !== change.idea);
    if (new Set(next).size !== next.length || next.some(idea => !idea.trim())) {
      setGiftError("This date has blank or duplicate gift ideas. Review the saved ideas before adding another.");
      return;
    }
    if (next.length > 20 || next.some(idea => idea.length > 200)) {
      setGiftError("A date can keep up to 20 gift ideas of 200 characters each.");
      return;
    }
    const submit = db.updateBirthdayGiftIdeas.bind(db);
    setGiftError("");
    void run(async () => {
      const result = await submit({ dateId, expected, next });
      if (result.ok) {
        if (change.kind === "add") setGiftDraft(null);
      } else {
        setGiftError(result.reason === "missing"
          ? "This date was removed. You can copy your unsaved gift idea."
          : "Gift ideas changed. Review the refreshed list and try again.");
      }
    });
  }

  const setReminder = (item: ImportantDate, key: keyof ReminderToggles, value: boolean) => {
    const column = key === "twoWeeks" ? "remind_two_weeks" : key === "twoDays" ? "remind_two_days" : "remind_on_day";
    void run(async () => {
      if (!(await writeDatePatch(item.id, { [column]: value }))) setSaveError("This date was removed. Choose another date.");
    });
  };

  const card = ({ item, next }: { item: ImportantDate; next: string }) => {
    const until = daysUntil(next, today);
    const l = label(next);
    const active = item.id === selected?.item.id;
    const initials = item.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    return (
      <button type="button" key={item.id} className={`bp-card bp-item bday-item${active ? " bday-item--selected" : ""}`}
        aria-pressed={active} disabled={saving} onClick={() => { setSelectedId(item.id); if (!draftRemoved) setSaveError(""); }}>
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
        <button type="button" className="bp-btn" disabled={saving} onClick={() => openDraft(blank())}>Add date</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" && <p className="bp-error" role="alert">Couldn't load dates.{" "}<button type="button" className="bp-btn" onClick={() => { void reload(); }}>Retry</button></p>}
          {saveError && <p className="bp-error" role="alert">{saveError}</p>}
          {draft && <DateForm draft={draft} removed={draftRemoved} disabled={saving} onChange={setDraft} onSubmit={save} onCancel={() => openDraft(null)} />}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : rows.length === 0 && state === "ready" ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>No dates yet</h2>
              <p>Add birthdays, anniversaries and expiry dates and keep them in one place.</p>
              <button type="button" className="bp-btn bp-btn--primary" disabled={saving} onClick={() => openDraft(blank())}>Add a date</button>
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
          {giftError && <p className="bp-error" role="alert">{giftError}</p>}
          {heldGift && <div className="bday-held-gift">
            <label className="bp-field">Unsaved gift idea<textarea rows={2} readOnly value={heldGift.text} /></label>
            <button type="button" className="bp-btn bp-btn--quiet" onClick={() => { setGiftDraft(null); setGiftError(""); }}>Clear draft</button>
          </div>}
          {selected ? (
            <ReminderPanel key={selected.item.id} item={selected.item} next={selected.next} timeZone={TIME_ZONE} disabled={saving}
              onReminder={(key, value) => setReminder(selected.item, key, value)}
              giftsAvailable={giftsAvailable && !heldGift}
              gift={giftDraft?.dateId === selected.item.id ? giftDraft.text : ""}
              setGift={text => setGiftDraft(text ? { dateId: selected.item.id, text } : null)}
              onGiftChange={change => changeGift(selected.item.id, change)}
              onEdit={() => openDraft({ id: selected.item.id, name: selected.item.name, kind: selected.item.kind, date: `${selected.item.year ?? today.slice(0, 4)}-${String(selected.item.month).padStart(2, "0")}-${String(selected.item.day).padStart(2, "0")}`, knowsYear: selected.item.year !== null, note: selected.item.note })}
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
