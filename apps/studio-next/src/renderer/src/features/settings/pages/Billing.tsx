import type { BillingDetails } from "@matrix-os/contracts/lifecycle";
import { CreditCard, Download, ExternalLink, FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, IconButton, Pill } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { fetchBillingDetails, fetchBillingStatus, openBillingPortal, restErrorCopy, type BillingStatus } from "../data/rest-api";
import { openExternal, WEB_ACCOUNT_URL } from "../data/rest-links";
import { cardLine, invoiceViews, planView, type InvoiceView, type PlanView } from "../data/rest-model";
import { Card, Section, SkeletonRows } from "../parts";
import { CardNote, ListRow, PlanCard } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 3g.16 `3050:15183`). */
const FIGMA_PLAN: PlanView = { label: "Builder", pill: { label: "Current", tone: "brand" }, line: "$100 / month · Main computer · 32 GB · renews Jan 7", canManage: true };
const FIGMA_CARD = { title: "Visa •••• 4242", sub: "Expires 08/28" };
const FIGMA_INVOICES: InvoiceView[] = [
  { id: "f1", date: "Dec 7, 2026", line: "$19.00 · Builder", status: { label: "Paid", tone: "done" }, pdfUrl: null },
  { id: "f2", date: "Nov 7, 2026", line: "$19.00 · Builder", status: { label: "Paid", tone: "done" }, pdfUrl: null },
  { id: "f3", date: "Nov 2, 2026", line: "$5.00 · AI credit", status: { label: "Paid", tone: "done" }, pdfUrl: null },
];

/**
 * 3g.16 Settings · Billing (`3050:15183`), read-only in Studio: plan, card and invoices from the
 * platform (`/billing/status`, `/billing/details`). Card and plan changes open the Stripe customer
 * portal or the Matrix web app; Studio never starts a checkout.
 */
export function BillingPage() {
  const fixture = fixtureActive("figma");
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [details, setDetails] = useState<BillingDetails | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [more, setMore] = useState<{ loading: boolean; invoices: InvoiceView[] }>({ loading: false, invoices: [] });
  const [portalBusy, setPortalBusy] = useState(false);

  useEffect(() => {
    if (fixture) return;
    let live = true;
    Promise.all([fetchBillingStatus(), fetchBillingDetails().catch((error: unknown) => {
      console.warn("[settings] billing details unavailable", error instanceof Error ? error.message : typeof error);
      return null;
    })]).then(
      ([nextStatus, nextDetails]) => { if (live) { setStatus(nextStatus); setDetails(nextDetails); } },
      (error: unknown) => { if (live) setFailed(restErrorCopy(error, "billing")); },
    );
    return () => { live = false; };
  }, [fixture]);

  const portal = async () => {
    setPortalBusy(true);
    try {
      openExternal(await openBillingPortal());
    } catch (error: unknown) {
      notify({ tone: "error", title: "Billing portal is unavailable", body: restErrorCopy(error, "the billing portal") });
    } finally {
      setPortalBusy(false);
    }
  };

  const loadMore = async () => {
    if (!details?.nextCursor) return;
    setMore((state) => ({ ...state, loading: true }));
    try {
      const page = await fetchBillingDetails(details.nextCursor);
      setMore((state) => ({ loading: false, invoices: [...state.invoices, ...invoiceViews(page)] }));
      setDetails({ ...details, nextCursor: page.nextCursor });
    } catch (error: unknown) {
      setMore((state) => ({ ...state, loading: false }));
      notify({ tone: "error", title: "Couldn't load more invoices", body: restErrorCopy(error, "billing") });
    }
  };

  const plan = fixture ? FIGMA_PLAN : planView(status, details);
  const card = fixture ? FIGMA_CARD : cardLine(details);
  const invoices = fixture ? FIGMA_INVOICES : [...invoiceViews(details), ...more.invoices];
  const loading = !fixture && !status && !failed;
  const manage = plan?.canManage ? () => void portal() : () => openExternal(WEB_ACCOUNT_URL);

  return (
    <>
      {loading ? <div aria-hidden className="h-[84px] rounded-[12px] border border-border-default bg-surface-base" /> : null}
      {failed ? (
        <PlanCard title="Billing" line={failed} actions={<Button size="sm" variant="outline" icon={ExternalLink} onClick={() => openExternal(WEB_ACCOUNT_URL)}>Open billing</Button>} />
      ) : null}
      {!loading && !failed && !plan ? (
        <PlanCard
          title="No plan"
          line="This account has no Matrix plan. Plans and trials start on the web."
          actions={<Button size="sm" variant="outline" icon={ExternalLink} onClick={() => openExternal(WEB_ACCOUNT_URL)}>Open billing</Button>}
        />
      ) : null}
      {plan ? (
        <PlanCard
          title={plan.label}
          titleTrail={<Pill tone={plan.pill.tone}>{plan.pill.label}</Pill>}
          line={plan.line}
          actions={(
            <>
              <Button size="sm" variant="outline" onClick={() => openExternal(WEB_ACCOUNT_URL)}>Change plan</Button>
              <Button size="sm" variant="primary" icon={ExternalLink} loading={portalBusy} onClick={manage}>Manage billing</Button>
            </>
          )}
        />
      ) : null}
      {plan ? (
        <>
          <Section title="Payment" className="mt-7">
            <Card label="Payment">
              {card ? (
                <ListRow icon={CreditCard} title={card.title} sub={card.sub} trail={<Button size="sm" variant="ghost" disabled={!plan.canManage || portalBusy} onClick={manage}>Update</Button>} />
              ) : <CardNote>No card on file.</CardNote>}
            </Card>
          </Section>
          <Section title="Invoices" className="mt-7">
            <Card label="Invoices">
              {invoices.length === 0 ? <CardNote>No invoices yet.</CardNote> : null}
              {invoices.map((invoice) => (
                <ListRow
                  key={invoice.id}
                  icon={FileText}
                  title={invoice.date}
                  sub={invoice.line}
                  trail={(
                    <>
                      <Pill tone={invoice.status.tone}>{invoice.status.label}</Pill>
                      <IconButton icon={Download} label={`Download invoice from ${invoice.date}`} disabled={!invoice.pdfUrl && !fixture} onClick={() => { if (invoice.pdfUrl) openExternal(invoice.pdfUrl); }} />
                    </>
                  )}
                />
              ))}
              {more.loading ? <SkeletonRows count={1} height={57} /> : null}
            </Card>
            {!fixture && details?.nextCursor ? <Button size="sm" variant="ghost" className="self-start" disabled={more.loading} onClick={() => void loadMore()}>Show more invoices</Button> : null}
          </Section>
        </>
      ) : null}
    </>
  );
}
