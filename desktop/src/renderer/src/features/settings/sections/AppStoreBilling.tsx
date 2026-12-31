import { APPLE_SUBSCRIPTIONS_URL, APP_STORE_BILLING_COPY, type AppStoreBillingView } from "@matrix-os/ui/billing";
import { ExternalLink } from "@renderer/lib/hugeicons";
import { Button } from "../../../design/primitives";

/** Why a plan bought in the iOS app needs attention, or when it ends (spec 2796). */
export function AppStoreBillingNotice({ plan: { notice } }: { plan: AppStoreBillingView }) {
  if (!notice) return null;
  const warning = notice.tone === "warning";
  return (
    <div
      role={warning ? "alert" : undefined}
      className="rounded-md border px-3 py-2"
      style={{ borderColor: warning ? "var(--warning)" : "var(--border-default)" }}
    >
      <p className="text-sm font-semibold" style={{ color: warning ? "var(--warning-text)" : "var(--text-primary)" }}>
        {notice.title}
      </p>
      <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>{notice.body}</p>
    </div>
  );
}

/** Takes the place of the Stripe portal: Apple bills the plan, so only Apple can change it. */
export function AppStoreBillingManagement({ plan, onOpen }: {
  plan: AppStoreBillingView;
  onOpen: (url: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>App Store subscription</p>
        <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          {plan.billsOwner ? APP_STORE_BILLING_COPY.billedBy : "This plan was billed by the App Store."}
        </p>
        {plan.billsOwner ? (
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>{APP_STORE_BILLING_COPY.howToManage}</p>
        ) : null}
      </div>
      <Button variant="primary" onClick={() => onOpen(APPLE_SUBSCRIPTIONS_URL)}>
        {plan.manageLabel}
        <ExternalLink size={14} />
      </Button>
    </div>
  );
}
