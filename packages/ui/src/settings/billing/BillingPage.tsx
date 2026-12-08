import type { BillingInvoice } from "@matrix-os/contracts/lifecycle";
import { useBillingDetails, type BillingDetailsLoader } from "./use-billing-details.js";

export interface BillingPlanSummary {
  label: string;
  monthlyUsd: number;
  memoryGb: number | null;
  computerLabel: string;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const amount = (invoice: BillingInvoice) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: invoice.currency.toUpperCase() }).format(invoice.amountMinor / 100);
const STATUS_LABELS: Record<BillingInvoice["status"], string> = { paid: "Paid", open: "Due", void: "Void", uncollectible: "Unpaid", draft: "Draft" };

/**
 * Settings · Billing for a paid owner (spec 2792 LC-9, Figma 3g.16
 * 3050:15183): plan, payment method and invoices (12 per page, AI credit
 * included). Card changes and cancellation open the Stripe portal; a missing
 * renewal date or card is left out, never guessed.
 */
export function BillingPage({ plan, loadDetails, onManageBilling, onChangePlan }: {
  plan: BillingPlanSummary;
  loadDetails: BillingDetailsLoader;
  onManageBilling?: () => void;
  onChangePlan?: () => void;
}) {
  const { details, failed, loadingMore, loadMore } = useBillingDetails(loadDetails);
  const facts = [
    `$${plan.monthlyUsd} / month`, plan.computerLabel, plan.memoryGb ? `${plan.memoryGb} GB` : null,
    details?.renewsAt ? `renews ${dateFormat.format(new Date(details.renewsAt))}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <div className="mx-billing">
      <section className="mx-settings-card mx-billing__plan">
        <div>
          <p className="mx-billing__plan-name">{plan.label} <span className="mx-billing__current">Current</span></p>
          <p className="mx-settings-row__description">{facts}</p>
        </div>
        <div className="mx-billing__actions">
          {onChangePlan ? <button type="button" className="mx-button" onClick={onChangePlan}>Change plan</button> : null}
          {onManageBilling ? <button type="button" className="mx-button mx-button--primary" onClick={onManageBilling}>Manage billing</button> : null}
        </div>
      </section>
      {failed && !details ? <p className="mx-settings-error" role="alert">Billing details are unavailable right now. Your plan is unaffected.</p> : null}
      {details?.paymentMethod ? (
        <>
          <h3 className="mx-settings-card__title">Payment</h3>
          <section className="mx-settings-card">
            <div className="mx-settings-row">
              <div className="mx-settings-row__text">
                <span className="mx-settings-row__label">{details.paymentMethod.brand[0]!.toUpperCase() + details.paymentMethod.brand.slice(1)} •••• {details.paymentMethod.last4}</span>
                <span className="mx-settings-row__description">Expires {String(details.paymentMethod.expMonth).padStart(2, "0")}/{String(details.paymentMethod.expYear).slice(-2)}</span>
              </div>
              {onManageBilling ? <button type="button" className="mx-button mx-button--quiet" onClick={onManageBilling}>Update</button> : null}
            </div>
          </section>
        </>
      ) : null}
      {details ? (
        <>
          <h3 className="mx-settings-card__title">Invoices</h3>
          {details.invoices.length === 0 ? (
            <p className="mx-settings-row__description">No invoices yet.</p>
          ) : (
            <section className="mx-settings-card">
              {details.invoices.map((invoice) => (
                <div key={invoice.id} className="mx-settings-row">
                  <div className="mx-settings-row__text">
                    <span className="mx-settings-row__label">{dateFormat.format(new Date(invoice.createdAt))}</span>
                    <span className="mx-settings-row__description">{amount(invoice)} · {invoice.description}</span>
                  </div>
                  <div className="mx-billing__invoice-actions">
                    <span className="mx-billing__status" data-status={invoice.status}>{STATUS_LABELS[invoice.status]}</span>
                    {invoice.pdfUrl ? <a className="mx-button mx-button--quiet" href={invoice.pdfUrl} target="_blank" rel="noreferrer noopener" aria-label={`Download invoice from ${dateFormat.format(new Date(invoice.createdAt))}`}>↓</a> : null}
                  </div>
                </div>
              ))}
            </section>
          )}
          {details.nextCursor ? <button type="button" className="mx-button" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? "Loading…" : "Show more invoices"}</button> : null}
        </>
      ) : null}
    </div>
  );
}
