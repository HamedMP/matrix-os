import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import icon from "../../../system/icons/brain-subscriptions.png";
import { appDb, day, errorText, findAll, num, str, type Row } from "./db";
import {
  isDay, nextRenewal, notUsedLately, parseAmountToMinor, renewalsByMonth, renewingWithin, todayLocal, totalsByCurrency, type Subscription,
} from "./model";
import { SubscriptionForm, type Draft } from "./SubscriptionForm";
import { RenewingSoon, SubscriptionsView } from "./SubscriptionsView";

const TABLE = "subscriptions";

function toSubscription(row: Row): Subscription | null {
  const id = str(row.id);
  const renewsOn = day(row.renews_on);
  if (!id || !str(row.name) || !renewsOn) return null;
  return {
    id, name: str(row.name), amountMinor: Math.max(0, Math.round(num(row.amount_minor))), currency: str(row.currency) || "EUR",
    cadence: row.cadence === "yearly" ? "yearly" : "monthly", renewsOn, remindDaysBefore: Math.max(0, Math.round(num(row.remind_days_before, 3))),
    cancelUrl: str(row.cancel_url), usedOn: day(row.used_on),
  };
}

const emptyDraft = (today: string): Draft => ({ id: null, name: "", amount: "", currency: "EUR", cadence: "monthly", renewsOn: today, remind: "3", cancelUrl: "" });

export default function App() {
  const today = useMemo(() => todayLocal(), []);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      setSubs((await findAll(TABLE, { renews_on: "asc" })).map(toSubscription).filter((sub): sub is Subscription => sub !== null));
      setState("ready");
    } catch (error: unknown) {
      console.warn("[subscriptions] load failed:", errorText(error));
      setState("error");
    }
  }, []);

  useEffect(() => {
    void reload();
    const unsubscribe = appDb()?.onChange?.(TABLE, () => void reload());
    return () => unsubscribe?.();
  }, [reload]);

  const totals = useMemo(() => totalsByCurrency(subs), [subs]);
  const soon = useMemo(() => renewingWithin(subs, today, 14), [subs, today]);
  const stale = useMemo(() => subs.filter((sub) => notUsedLately(sub, today)), [subs, today]);
  const upcoming = useMemo(() => renewalsByMonth(subs, today, 60), [subs, today]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    const amountMinor = parseAmountToMinor(draft.amount);
    if (!draft.name.trim() || amountMinor === null || !isDay(draft.renewsOn)) {
      setFormError("Add a name, an amount like 9.99 and a renewal date.");
      return;
    }
    const payload = {
      name: draft.name.trim().slice(0, 120), amount_minor: amountMinor, currency: draft.currency, cadence: draft.cadence,
      renews_on: draft.renewsOn, remind_days_before: Math.min(60, Math.max(0, Math.round(Number(draft.remind) || 0))), cancel_url: draft.cancelUrl.trim().slice(0, 500),
    };
    setSaving(true);
    try {
      const db = appDb();
      if (!db) throw new Error("Subscriptions storage unavailable");
      if (draft.id) {
        const result = await db.update(TABLE, draft.id, payload);
        if (!result.ok) throw new Error("Subscription update rejected");
      } else {
        const result = await db.insert(TABLE, { ...payload, used_on: null });
        if (!result.id) throw new Error("Subscription insert rejected");
      }
      setDraft(null);
      setFormError(null);
      await reload();
    } catch (error: unknown) {
      console.warn("[subscriptions] save failed:", errorText(error));
      setFormError("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function mutate(id: string, change: Record<string, unknown> | "delete") {
    try {
      const db = appDb();
      if (!db) throw new Error("Subscriptions storage unavailable");
      const result = change === "delete" ? await db.delete(TABLE, id) : await db.update(TABLE, id, change);
      if (!result.ok) throw new Error("Subscription change rejected");
      setActionError(null);
      await reload();
    } catch (error: unknown) {
      console.warn("[subscriptions] update failed:", errorText(error));
      setActionError("Couldn't update the subscription. Try the action again.");
    }
  }

  const edit = (sub: Subscription) => {
    if (saving) return;
    setFormError(null);
    setDraft({
      id: sub.id, name: sub.name, amount: (sub.amountMinor / 100).toFixed(2), currency: sub.currency, cadence: sub.cadence,
      renewsOn: nextRenewal(sub.renewsOn, sub.cadence, today), remind: String(sub.remindDaysBefore), cancelUrl: sub.cancelUrl,
    });
  };

  return (
    <div className="bp-app">
      <header className="bp-header">
        <img className="bp-header__icon" src={icon} alt="" />
        <h1>Subscriptions</h1>
        {(state === "ready" || subs.length > 0) && <span className="bp-header__sub">{subs.length === 0 ? "Nothing tracked yet" : `${subs.length} tracked · added by you`}</span>}
        <span className="bp-header__spacer" />
        <button type="button" className="bp-btn" disabled={saving} onClick={() => { setDraft(emptyDraft(today)); setFormError(null); }}>Add one</button>
      </header>
      <div className="bp-body">
        <main className="bp-main">
          {state === "error" && <div className="bp-error subs-load-error" role="alert"><span>Couldn't load your subscriptions.</span><button type="button" className="bp-btn" onClick={() => void reload()}>Retry</button></div>}
          {actionError && <p className="bp-error" role="alert">{actionError}</p>}
          {draft && <SubscriptionForm draft={draft} error={formError} saving={saving} onChange={setDraft} onSubmit={save} onCancel={() => setDraft(null)} />}
          {state === "loading" && <div className="bp-loading">Loading…</div>}
          {state === "ready" && subs.length === 0 && (
            <div className="bp-empty">
              <img src={icon} alt="" />
              <h2>No subscriptions yet</h2>
              <p>Add what you pay for to see totals and upcoming renewals.</p>
              {!draft && <button type="button" className="bp-btn bp-btn--primary" onClick={() => setDraft(emptyDraft(today))}>Add a subscription</button>}
            </div>
          )}
          {subs.length > 0 && (
            <SubscriptionsView subs={subs} today={today} totals={totals} soon={soon} stale={stale} onEdit={edit} onUsed={(id) => void mutate(id, { used_on: today })} onDelete={(id) => void mutate(id, "delete")} />
          )}
        </main>
        {(state === "ready" || subs.length > 0) && <RenewingSoon today={today} upcoming={upcoming} onEdit={edit} />}
      </div>
    </div>
  );
}
