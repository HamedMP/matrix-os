import { daysBetween, formatMoney, lastUsedLabel, nextRenewal, notUsedLately, safeCancelLink, type CurrencyTotal, type Subscription } from "./model";

export function shortDate(dayText: string): { day: string; month: string } {
  const date = new Date(`${dayText}T00:00:00Z`);
  return { day: String(date.getUTCDate()), month: date.toLocaleString(undefined, { month: "short", timeZone: "UTC" }).toUpperCase() };
}

interface ViewProps {
  subs: readonly Subscription[];
  today: string;
  totals: readonly CurrencyTotal[];
  soon: readonly Subscription[];
  stale: readonly Subscription[];
  onEdit(sub: Subscription): void;
  onUsed(id: string): void;
  onDelete(id: string): void;
}

/** KPI cards and the subscriptions table (Figma D1/D8). Totals are per currency, never summed across currencies. */
export function SubscriptionsView({ subs, today, totals, soon, stale, onEdit, onUsed, onDelete }: ViewProps) {
  return (
    <>
      <section className="subs-kpis" aria-label="Totals">
        <div className="bp-card subs-kpi">
          <span className="bp-muted">Every month</span>
          {totals.filter((t) => t.monthlyCount > 0).map((t) => <strong key={t.currency} className="bp-num">{formatMoney(t.monthlyMinor, t.currency)}</strong>)}
          <small className="bp-muted">{totals.reduce((n, t) => n + t.monthlyCount, 0)} monthly</small>
        </div>
        <div className="bp-card subs-kpi">
          <span className="bp-muted">Every year</span>
          {totals.filter((t) => t.yearlyCount > 0).map((t) => <strong key={t.currency} className="bp-num">{formatMoney(t.yearlyMinor, t.currency)}</strong>)}
          <small className="bp-muted">{totals.reduce((n, t) => n + t.yearlyCount, 0)} yearly</small>
        </div>
        <div className="bp-card subs-kpi">
          <span className="bp-muted">Renewing in 14 days</span>
          <strong>{soon.length}</strong>
          <small className="bp-muted">{soon.map((s) => s.name).join(", ") || "None"}</small>
        </div>
        <div className="bp-card subs-kpi">
          <span className="bp-muted">Not used lately</span>
          <strong>{stale.length}</strong>
          <small>{stale.length ? stale.map((s) => <span key={s.id} className="bp-chip bp-chip--warn">{s.name}</span>) : <span className="bp-muted">Only counts what you marked as used</span>}</small>
        </div>
      </section>
      <div className="bp-card">
        <table className="bp-table">
          <thead><tr><th>Service</th><th>Amount</th><th>Renews</th><th>Last used</th><th>Found in</th><th><span className="subs-sr">Actions</span></th></tr></thead>
          <tbody>
            {subs.map((sub) => {
              const link = safeCancelLink(sub.cancelUrl);
              const next = shortDate(nextRenewal(sub.renewsOn, sub.cadence, today));
              return (
                <tr key={sub.id}>
                  <td><button type="button" className="subs-name" onClick={() => onEdit(sub)}><span className="bp-avatar">{sub.name[0]?.toUpperCase()}</span>{sub.name}</button>
                    {link ? <div className="bp-item__sub">{link.kind === "link" ? <a href={link.href} target="_blank" rel="noreferrer noopener">Cancel page · {link.domain}</a> : <>Cancel at {link.domain}</>}</div> : null}</td>
                  <td className="bp-num">{formatMoney(sub.amountMinor, sub.currency)} /{sub.cadence === "monthly" ? "mo" : "yr"}</td>
                  <td>{next.day} {next.month.charAt(0)}{next.month.slice(1).toLowerCase()}</td>
                  <td>{notUsedLately(sub, today) ? <span className="bp-chip bp-chip--warn">{lastUsedLabel(sub, today)}</span> : lastUsedLabel(sub, today)}</td>
                  <td className="bp-muted">Added by you</td>
                  <td className="subs-actions">
                    <button type="button" className="bp-btn" onClick={() => onUsed(sub.id)}>I use this</button>
                    <button type="button" className="bp-btn bp-btn--quiet" aria-label={`Delete ${sub.name}`} onClick={() => onDelete(sub.id)}>Delete</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** The side panel: renewals in the next 60 days and the "Matrix never cancels" promise. */
export function RenewingSoon({ today, upcoming }: { today: string; upcoming: ReadonlyArray<{ month: string; items: ReadonlyArray<{ sub: Subscription; next: string }> }> }) {
  const rows = upcoming.flatMap((group) => group.items);
  return (
    <aside className="bp-aside" aria-label="Renewing soon">
      <h2 className="bp-label">Renewing soon</h2>
      {rows.length === 0 ? <p className="bp-muted">Nothing renews in the next 60 days.</p> : rows.map(({ sub, next }) => (
        <div key={sub.id} className="subs-soon">
          <span className="subs-soon__date"><strong>{shortDate(next).day}</strong><small>{shortDate(next).month}</small></span>
          <span className="subs-soon__name">{sub.name}<small className="bp-muted">{daysBetween(today, next) <= sub.remindDaysBefore ? "Reminder due" : `Reminder ${sub.remindDaysBefore} days before`}</small></span>
          <span className="bp-num bp-muted">{formatMoney(sub.amountMinor, sub.currency)}</span>
        </div>
      ))}
      <p className="bp-note">Matrix never cancels anything for you. It reminds you and links to the cancel page.</p>
      <p className="bp-note" aria-disabled="true">Connect Gmail in Brain to find these automatically.</p>
    </aside>
  );
}
