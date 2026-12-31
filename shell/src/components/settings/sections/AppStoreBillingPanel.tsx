"use client";

import { APPLE_SUBSCRIPTIONS_URL, APP_STORE_BILLING_COPY, type AppStoreBillingView } from "@matrix-os/ui/billing";
import { Button } from "@/components/ui/button";
import { AlertCircleIcon, ExternalLinkIcon, RefreshCwIcon } from "@/lib/hugeicons";
import { BillingMetric } from "./BillingManagementPanel";

/**
 * Settings > Billing for a plan bought in the iOS app (spec 2796): read-only.
 * Apple bills it, so there is no Stripe portal, checkout, add-on or receipt
 * control here; the server refuses them for this owner.
 */
export function AppStoreBillingPanel({ view }: { view: AppStoreBillingView }) {
  return (
    <div className="space-y-3">
      <AppStoreBillingNotice view={view} />
      <section className="rounded-[22px] border border-forest/15 bg-[#fbf7ed] p-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-forest/55">
              {view.billsOwner ? "Current plan" : "Previous plan"}
            </p>
            <h3 className="mt-2 text-2xl font-semibold tracking-tight text-deep">{view.planLabel}</h3>
            {view.billsOwner ? (
              <>
                <p className="mt-1 text-sm leading-6 text-forest/65">{APP_STORE_BILLING_COPY.billedBy}</p>
                <p className="text-sm leading-6 text-forest/65">{APP_STORE_BILLING_COPY.howToManage}</p>
              </>
            ) : null}
          </div>
          <Button
            asChild
            size="lg"
            className="rounded-xl bg-forest px-3.5 font-semibold text-ember-foreground hover:bg-forest/90"
          >
            <a href={APPLE_SUBSCRIPTIONS_URL} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon aria-hidden="true" />
              {view.manageLabel}
            </a>
          </Button>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <BillingMetric label="Status" value={view.statusLabel} />
          {view.facts.map((fact) => <BillingMetric key={fact.label} label={fact.label} value={fact.value} />)}
        </div>
      </section>
    </div>
  );
}

function AppStoreBillingNotice({ view: { notice, state } }: { view: AppStoreBillingView }) {
  if (!notice) return null;
  const warning = notice.tone === "warning";
  return (
    <section
      role={warning ? "alert" : undefined}
      className={`flex gap-3 rounded-[22px] border p-4 ${warning ? "border-ember/30 bg-ember/10" : "border-forest/12 bg-white"}`}
    >
      <AlertCircleIcon
        className={`mt-0.5 size-4 shrink-0 ${warning ? "text-ember" : "text-forest/45"}`}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <h4 className="text-sm font-semibold text-deep">{notice.title}</h4>
        <p className="mt-1 text-sm leading-6 text-forest/70">{notice.body}</p>
        {state === "paused" ? (
          // The billing gate keeps its own copy of the status, so a paid owner gets in with a full reload.
          <Button variant="outline" size="sm" className="mt-3" onClick={() => window.location.reload()}>
            <RefreshCwIcon aria-hidden="true" />
            Check again
          </Button>
        ) : null}
      </div>
    </section>
  );
}
