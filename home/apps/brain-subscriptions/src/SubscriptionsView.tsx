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
          {totals.filter((t) => t.monthlyCount > 0).map((t) => <strong key={t.currency}>{formatMoney(t.monthlyMinor, t.currency)}</strong>)}
          <small className="bp-muted">{totals.reduce((n, t) => n + t.monthlyCount, 0)} monthly</small>
        </div>
        <div className="bp-card subs-kpi">
          <span className="bp-muted">Every year</span>
          {totals.filter((t) => t.yearlyCount > 0).map((t) => <strong key={t.currency}>{formatMoney(t.yearlyMinor, t.currency)}</strong>)}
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
      <div className="bp-card subs-table">
        <table className="bp-table">
          <thead><tr><th>Service</th><th>Amount</th><th>Renews</th><th>Last used</th><th>Found in</th><th><span className="subs-sr">Actions</span></th></tr></thead>
          <tbody>
            {subs.map((sub) => {
              const link = safeCancelLink(sub.cancelUrl);
              const next = shortDate(nextRenewal(sub.renewsOn, sub.cadence, today));
              return (
                <tr key={sub.id}>
                  <td><button type="button" className="subs-name" onClick={() => onEdit(sub)}><span className="bp-avatar" aria-hidden="true">{sub.name[0]?.toUpperCase()}</span>{sub.name}</button>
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

/** Upcoming renewals and the first one with an older usage mark. */
export function RenewingSoon({ today, upcoming, onEdit }: { today: string; upcoming: ReadonlyArray<{ month: string; items: ReadonlyArray<{ sub: Subscription; next: string }> }>; onEdit(sub: Subscription): void }) {
  const rows = upcoming.flatMap((group) => group.items);
  const review = rows.find(({ sub }) => notUsedLately(sub, today));
  return (
    <aside className="bp-aside" aria-label="Renewing soon">
      <h2 className="bp-label">Renewing soon</h2>
      {rows.length === 0 ? <p className="bp-muted">Nothing renews in the next 60 days.</p> : rows.map(({ sub, next }) => (
        <div key={sub.id} className="subs-soon">
          <span className="subs-soon__date"><strong>{shortDate(next).day}</strong><small>{shortDate(next).month}</small></span>
          <span className="subs-soon__name">{sub.name}<small className="bp-muted">{daysBetween(today, next) <= sub.remindDaysBefore ? "In reminder window" : `Reminder setting · ${sub.remindDaysBefore} days before`}</small></span>
          <span className="bp-num bp-muted">{formatMoney(sub.amountMinor, sub.currency)}</span>
        </div>
      ))}
      {review && (
        <section className="bp-card subs-review" aria-label="Review before renewal">
          <h3>Review before renewal</h3>
          <p>{review.sub.name} renews on {shortDate(review.next).day} {shortDate(review.next).month.toLowerCase()} for {formatMoney(review.sub.amountMinor, review.sub.currency)}.</p>
          <p className="bp-muted">Last marked used {lastUsedLabel(review.sub, today)}.</p>
          <button type="button" className="bp-btn bp-btn--primary" onClick={() => onEdit(review.sub)}>Edit reminder</button>
        </section>
      )}
      <p className="bp-note">Open a subscription to edit its renewal date, reminder timing, or cancellation link.</p>
    </aside>
  );
}
