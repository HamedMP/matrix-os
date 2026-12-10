import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import icon from "../../../system/icons/chores.png";
import { appDb, day, errorText, findAll, num, str, type Row } from "./db";
import { fairness, todayLocal, weekDays, type Chore, type Completion, type Swap } from "./model";
import type { ChoreAssignment } from "./matrix-os";

const CHORES = "chores";
const COMPLETIONS = "completions";
const SWAPS = "swaps";
const ME = "You";

const toChore = (row: Row): Chore | null => (str(row.id) && str(row.name)
  ? { id: str(row.id), name: str(row.name), assignee: str(row.assignee) || ME, day: Math.min(6, Math.max(0, Math.round(num(row.day)))), weight: Math.min(3, Math.max(1, Math.round(num(row.weight, 1)))) }
  : null);
const toCompletion = (row: Row): (Completion & { choreId: string }) | null => {
  const doneOn = day(row.done_on);
  return doneOn ? { choreId: str(row.chore_id), person: str(row.person), doneOn, weight: num(row.weight, 1) } : null;
};
const toSwap = (row: Row): Swap | null => (str(row.id)
  ? { id: str(row.id), choreId: str(row.chore_id), withChoreId: str(row.with_chore_id), status: row.status === "accepted" ? "accepted" : row.status === "declined" ? "declined" : "requested" }
  : null);

function assignment(rows: readonly Row[], id: string): ChoreAssignment | null {
  const row = rows.find(entry => entry.id === id);
  return row && (row.assignee === null || typeof row.assignee === "string") ? { id, assignee: row.assignee } : null;
}

async function hasAtomicSwap(db: ReturnType<typeof appDb>): Promise<boolean> {
  if (!db?.acceptChoreSwap || !db.personalWritesAvailable) return false;
  try {
    return (await db.personalWritesAvailable()) === true;
  } catch (failure: unknown) {
    console.warn("[chores] swap availability check failed:", errorText(failure));
    return false;
  }
}

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const week = useMemo(() => weekDays(today), [today]);
  const [choreRows, setChoreRows] = useState<Row[]>([]);
  const [completions, setCompletions] = useState<Array<Completion & { choreId: string }>>([]);
  const [swaps, setSwaps] = useState<Swap[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<{ name: string; assignee: string; day: number; weight: number } | null>(null);
  const [swapAvailable, setSwapAvailable] = useState(false);
  const [swapDraft, setSwapDraft] = useState<{ a: string; b: string } | null>(null);
  const [decidingSwap, setDecidingSwap] = useState(false);
  const [swapError, setSwapError] = useState("");
  const busy = useRef(false);

  const reload = useCallback(async () => {
    try {
      const [c, d, s] = await Promise.all([findAll(CHORES, { day: "asc" }), findAll(COMPLETIONS, { done_on: "desc" }), findAll(SWAPS)]);
      setChoreRows(c);
      setCompletions(d.map(toCompletion).filter((x): x is Completion & { choreId: string } => x !== null));
      setSwaps(s.map(toSwap).filter((x): x is Swap => x !== null));
      setState("ready");
    } catch (error: unknown) {
      console.warn("[chores] load failed:", errorText(error));
      setState("error");
    }
  }, []);
  useEffect(() => {
    void reload();
    const db = appDb();
    const stops = [CHORES, COMPLETIONS, SWAPS].map((table) => db?.onChange?.(table, () => void reload()));
    return () => { for (const stop of stops) stop?.(); };
  }, [reload]);

  useEffect(() => {
    let active = true;
    void hasAtomicSwap(appDb()).then(available => {
      if (active) setSwapAvailable(available);
    });
    return () => { active = false; };
  }, []);

  const chores = useMemo(() => choreRows.map(toChore).filter((chore): chore is Chore => chore !== null), [choreRows]);
  const people = useMemo(() => [...new Set([ME, ...chores.map((c) => c.assignee)])], [chores]);
  const shares = useMemo(() => fairness(completions, today.slice(0, 7)), [completions, today]);
  const doneThisWeek = (choreId: string) => completions.some((c) => c.choreId === choreId && c.doneOn >= week[0]! && c.doneOn <= week[6]!);
  const pending = swaps.filter((s) => s.status === "requested");
  const mine = chores.filter((c) => c.assignee === ME);

  async function run(work: () => Promise<unknown>) {
    if (busy.current) return;
    busy.current = true;
    try {
      await work();
      await reload();
    } catch (error: unknown) {
      console.warn("[chores] update failed:", errorText(error));
      setState("error");
    } finally {
      busy.current = false;
    }
  }

  function addChore(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.name.trim()) return;
    void run(async () => {
      await appDb()?.insert(CHORES, { name: draft.name.trim().slice(0, 80), assignee: draft.assignee.trim().slice(0, 40) || ME, day: draft.day, weight: draft.weight });
      setDraft(null);
    });
  }

  const markDone = (chore: Chore) => void run(async () => appDb()?.insert(COMPLETIONS, { chore_id: chore.id, person: chore.assignee, done_on: today, weight: chore.weight }));

  function requestSwap(event: FormEvent) {
    event.preventDefault();
    const db = appDb();
    if (!swapAvailable || !db || !swapDraft?.a || !swapDraft.b || swapDraft.a === swapDraft.b) return;
    void run(async () => {
      if (!(await hasAtomicSwap(db))) {
        setSwapAvailable(false);
        setSwapDraft(null);
        return;
      }
      await db.insert(SWAPS, { chore_id: swapDraft.a, with_chore_id: swapDraft.b, status: "requested", requested_by: ME });
      setSwapDraft(null);
    });
  }

  async function accept(swap: Swap) {
    const db = appDb();
    const submit = db?.acceptChoreSwap?.bind(db);
    if (!swapAvailable || !submit || busy.current || swap.status !== "requested") return;
    const chore = assignment(choreRows, swap.choreId);
    const withChore = assignment(choreRows, swap.withChoreId);
    if (!chore || !withChore || chore.id === withChore.id) {
      setSwapError("These chores are unavailable. Reload the rota before trying again.");
      return;
    }
    setDecidingSwap(true);
    setSwapError("");
    try {
      await run(async () => {
        try {
          const result = await submit({ swapId: swap.id, chore, withChore });
          if (!result.ok) {
            setSwapError("The swap changed. Check the refreshed rota before trying again.");
          } else if (result.outcome === "accepted") {
            setChoreRows(current => current.map(row => {
              const next = result.assignments.find(entry => entry.id === row.id);
              return next ? { ...row, assignee: next.assignee } : row;
            }));
            setSwaps(current => current.map(entry => entry.id === result.swapId ? { ...entry, status: "accepted" } : entry));
          }
        } catch (failure: unknown) {
          console.warn("[chores] swap failed:", errorText(failure));
          setSwapError("Couldn't confirm the swap. Check the refreshed rota before trying again.");
        }
      });
    } finally {
      setDecidingSwap(false);
    }
  }

  async function decline(swap: Swap) {
    const db = appDb();
    if (!db || busy.current) return;
    setDecidingSwap(true);
    setSwapError("");
    try {
      await run(async () => {
        try {
          const result = await db.update(SWAPS, swap.id, { status: "declined" });
          if (result.ok) return;
        } catch (failure: unknown) {
          console.warn("[chores] swap decline failed:", errorText(failure));
        }
        setSwapError("Couldn't decline the swap. Check the refreshed rota.");
      });
    } finally {
      setDecidingSwap(false);
    }
  }

  const name = (choreId: string) => chores.find((c) => c.id === choreId)?.name ?? "a chore";

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>Chores</h1>
        <span className="bp-header__sub">{people.join(" and ")} · week of {new Date(`${week[0]}T00:00:00Z`).toLocaleString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })}</span>
        <span className="bp-header__spacer" />
        {swapAvailable && <button type="button" className="bp-btn" disabled={chores.length < 2 || decidingSwap}
          onClick={() => setSwapDraft({ a: chores[0]?.id ?? "", b: chores[1]?.id ?? "" })}>Swap a chore</button>}
        <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft({ name: "", assignee: ME, day: 0, weight: 1 })}>Add chore</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" ? <p className="bp-error" role="alert">Couldn't load or save chores. Try again.</p> : null}
          {draft ? (
            <form className="bp-card bp-form" onSubmit={addChore} aria-label="Add chore">
              <div className="bp-form__row">
                <label className="bp-field">Chore<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
                <label className="bp-field">Who<input value={draft.assignee} onChange={(e) => setDraft({ ...draft, assignee: e.target.value })} list="chores-people" /></label>
                <label className="bp-field">Day<select value={draft.day} onChange={(e) => setDraft({ ...draft, day: Number(e.target.value) })}>{week.map((d, i) => <option key={d} value={i}>{new Date(`${d}T00:00:00Z`).toLocaleString(undefined, { weekday: "long", timeZone: "UTC" })}</option>)}</select></label>
                <label className="bp-field">Effort<select value={draft.weight} onChange={(e) => setDraft({ ...draft, weight: Number(e.target.value) })}><option value={1}>Light</option><option value={2}>Medium</option><option value={3}>Heavy</option></select></label>
              </div>
              <datalist id="chores-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
              <div className="bp-form__actions">
                <button type="button" className="bp-btn bp-btn--quiet" onClick={() => setDraft(null)}>Cancel</button>
                <button type="submit" className="bp-btn bp-btn--primary">Add</button>
              </div>
            </form>
          ) : null}
          {swapDraft && (
            <form className="bp-card bp-form" aria-label="Request a swap" onSubmit={requestSwap}>
              <div className="bp-form__row">
                <label className="bp-field">Swap<select value={swapDraft.a} onChange={(event) => setSwapDraft({ ...swapDraft, a: event.target.value })}>{chores.map(chore => <option key={chore.id} value={chore.id}>{chore.name} ({chore.assignee})</option>)}</select></label>
                <label className="bp-field">for<select value={swapDraft.b} onChange={(event) => setSwapDraft({ ...swapDraft, b: event.target.value })}>{chores.map(chore => <option key={chore.id} value={chore.id}>{chore.name} ({chore.assignee})</option>)}</select></label>
              </div>
              <div className="bp-form__actions">
                <button type="button" className="bp-btn bp-btn--quiet" onClick={() => setSwapDraft(null)}>Cancel</button>
                <button type="submit" className="bp-btn bp-btn--primary" disabled={swapDraft.a === swapDraft.b || decidingSwap}>Ask for the swap</button>
              </div>
            </form>
          )}
          {state === "loading" ? <div className="bp-loading">Loading…</div> : chores.length === 0 ? (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>No chores yet</h2>
              <p>Add the jobs around the house and who does them; Matrix keeps the week fair.</p>
              <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft({ name: "", assignee: ME, day: 0, weight: 1 })}>Add a chore</button>
            </div>
          ) : (
            <>
              <div className="bp-card chores-grid">
                <table className="bp-table chores-table" aria-label="This week's rota">
                  <thead><tr>
                    <th>Chore</th>
                    {week.map((d) => <th key={d} className={d === today ? "chores-today" : ""}>{new Date(`${d}T00:00:00Z`).toLocaleString(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" })}</th>)}
                  </tr></thead>
                  <tbody>
                    {chores.map((chore) => (
                      <tr key={chore.id}>
                        <td className="chores-name">{chore.name}</td>
                        {week.map((d, i) => (
                          <td key={d}>{i === chore.day ? (
                            <button type="button" className={`chores-pill${chore.assignee === ME ? " chores-pill--me" : ""}${doneThisWeek(chore.id) ? " chores-pill--done" : ""}`}
                              aria-label={`${chore.name}: ${chore.assignee}${doneThisWeek(chore.id) ? ", done" : ", mark done"}`} disabled={doneThisWeek(chore.id)} onClick={() => markDone(chore)}>{chore.assignee}</button>
                          ) : null}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="bp-card chores-meter">
                <div className="chores-meter__head"><strong>This month</strong>
                  <span className="bp-muted">{shares ? shares.map((s) => `${s.person} ${Math.round(s.share * 100)}%`).join(" · ") : "No chores done yet"}</span></div>
                {shares ? <div className="chores-meter__bar">{shares.map((s, i) => <span key={s.person} style={{ width: `${s.share * 100}%` }} className={`chores-meter__part chores-meter__part--${i % 3}`} />)}</div> : null}
              </div>
            </>
          )}
        </main>
        <aside className="bp-aside" aria-label="Your week">
          <h2 className="bp-label">Your week</h2>
          {mine.length === 0 ? <p className="bp-muted">Nothing on your list this week.</p> : mine.map((chore) => (
            <label key={chore.id} className="chores-mine"><input type="checkbox" checked={doneThisWeek(chore.id)} disabled={doneThisWeek(chore.id)} onChange={() => markDone(chore)} />
              <span>{chore.name}<small className="bp-muted">{new Date(`${week[chore.day]}T00:00:00Z`).toLocaleString(undefined, { weekday: "long", timeZone: "UTC" })}</small></span></label>
          ))}
          {swapError && <p className="bp-error" role="alert">{swapError}</p>}
          {!swapAvailable && (chores.length >= 2 || pending.length > 0) && <p className="bp-muted">Swapping chores is temporarily unavailable.</p>}
          {pending.map((swap) => (
            <div key={swap.id} className="bp-card chores-swap">
              <p>Swap {name(swap.choreId)} for {name(swap.withChoreId)} this week?</p>
              <div className="people-actions">
                {swapAvailable && <button type="button" className="bp-btn bp-btn--primary" disabled={decidingSwap} onClick={() => { void accept(swap); }}>Swap</button>}
                <button type="button" className="bp-btn bp-btn--quiet" disabled={decidingSwap} onClick={() => { void decline(swap); }}>Not this week</button>
              </div>
            </div>
          ))}
          <p className="bp-note">Housemates are names in your rota; nothing is sent to them yet.</p>
        </aside>
      </div>
    </div>
  );
}
