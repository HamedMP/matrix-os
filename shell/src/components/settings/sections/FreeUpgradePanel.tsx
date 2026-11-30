"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  closestMatrixRegionSlug, describeFreeUpgrade, FreeUpgradeQuoteSchema,
  MATRIX_HOSTED_BILLING_PLANS, MATRIX_HOSTED_BILLING_REGIONS, UpgradeStatusSchema,
  type FreeUpgradeQuote, type MatrixHostedBillingPlanSlug, type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";
import { toast } from "sonner";
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

async function requestUpgrade(path: string, signal: AbortSignal, body?: object): Promise<unknown> {
  const response = await fetch(`/billing/${path}`, {
    method: body ? "POST" : "GET",
    credentials: "include",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    const result: unknown = await response.json();
    if (typeof result === "object" && result !== null && "code" in result) {
      if (result.code === "checkout_pending") throw new Error("Checkout is already open. Use the original selection to continue.");
      if (result.code === "capacity_unavailable") throw new Error("That configuration is unavailable. Try a different region or plan.");
    }
    throw new Error("Upgrade is unavailable. Try again in a moment.");
  }
  return response.json();
}

function checkoutUrl(body: unknown): string {
  if (typeof body !== "object" || body === null || !("url" in body) || typeof body.url !== "string") {
    throw new Error("Missing Checkout URL");
  }
  const url = new URL(body.url);
  if (url.origin !== "https://checkout.stripe.com") throw new Error("Invalid Checkout URL");
  return url.href;
}

export function FreeUpgradePanel({ free, onCheckoutNavigate, returnPath, onComplete }: {
  free: boolean;
  onCheckoutNavigate?: (url: string) => void;
  returnPath?: string;
  onComplete?: () => void;
}) {
  const availability = useQuery({
    queryKey: ["settings", "free-upgrade", "availability"],
    enabled: free,
    queryFn: async ({ signal }) => {
      const result = await requestUpgrade("upgrade/availability", signal);
      return typeof result === "object" && result !== null && "available" in result && result.available === true;
    },
    retry: false,
  });
  const status = useQuery({
    queryKey: ["settings", "free-upgrade", "status"],
    queryFn: async ({ signal }) => UpgradeStatusSchema.parse(await requestUpgrade("upgrade/status", signal)),
    refetchInterval: (query) => query.state.data?.status === "complete" ? false : 5_000,
    retry: false,
  });
  const [planSlug, setPlanSlug] = useState<MatrixHostedBillingPlanSlug>("matrix_starter");
  const [regionSlug, setRegionSlug] = useState<MatrixHostedBillingRegionSlug>(
    () => closestMatrixRegionSlug(Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  const [quote, setQuote] = useState<FreeUpgradeQuote | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const announced = useRef(false);
  const message = describeFreeUpgrade(status.data);
  const completed = status.data?.status === "complete";

  useEffect(() => {
    if (!completed || announced.current) return;
    announced.current = true;
    if (free) {
      toast.success(message ?? "Your new computer is ready");
      onComplete?.();
    }
  }, [completed, free, message, onComplete]);

  async function reviewQuote() {
    setPending(true);
    setError(null);
    try {
      const body = await requestUpgrade("upgrade/hold", AbortSignal.timeout(10_000), { planSlug, regionSlug });
      setQuote(FreeUpgradeQuoteSchema.parse(body));
    } catch (cause: unknown) {
      setError(upgradeErrorMessage(cause));
    }
    setPending(false);
  }

  async function checkout() {
    if (!quote) return;
    setPending(true);
    setError(null);
    try {
      const body = await requestUpgrade("checkout", AbortSignal.timeout(10_000), {
        mode: "upgrade", upgradeId: quote.upgradeId, planSlug: quote.quote.planSlug,
        regionSlug: quote.quote.regionSlug, returnPath,
      });
      const url = checkoutUrl(body);
      if (onCheckoutNavigate) onCheckoutNavigate(url);
      else window.location.assign(url);
    } catch (cause: unknown) {
      setQuote(null);
      setError(upgradeErrorMessage(cause));
    }
    setPending(false);
  }

  if (!message && !free) return null;
  if (!message && availability.data !== true) {
    return <p className="text-sm text-forest/65">{FREE_PLAN_COPY.morePlans}</p>;
  }
  const moving = status.data?.status === "moving" || status.data?.status === "confirming_payment";
  return (
    <section className="space-y-3 rounded-[22px] border border-forest/15 bg-cream/40 p-4">
      <h3 className="text-base font-semibold text-deep">{message ?? "Upgrade your Free computer"}</h3>
      {moving ? <p role="status" className="text-sm text-forest/65">You can keep using your computer until the final sync.</p> : null}
      {!moving && !completed && free && availability.data === true ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select value={planSlug} disabled={pending} onValueChange={(value) => {
              const plan = MATRIX_HOSTED_BILLING_PLANS.find(candidate => candidate.slug === value);
              if (plan) { setPlanSlug(plan.slug); setQuote(null); }
            }}>
              <SelectTrigger aria-label="Upgrade plan"><SelectValue /></SelectTrigger>
              <SelectContent>{MATRIX_HOSTED_BILLING_PLANS.map(plan => (
                <SelectItem key={plan.slug} value={plan.slug}>{plan.label}</SelectItem>
              ))}</SelectContent>
            </Select>
            <Select value={regionSlug} disabled={pending} onValueChange={(value) => {
              const region = MATRIX_HOSTED_BILLING_REGIONS.find(candidate => candidate.slug === value);
              if (region) { setRegionSlug(region.slug); setQuote(null); }
            }}>
              <SelectTrigger aria-label="Upgrade region"><SelectValue /></SelectTrigger>
              <SelectContent>{MATRIX_HOSTED_BILLING_REGIONS.map(region => (
                <SelectItem key={region.slug} value={region.slug}>{region.label}</SelectItem>
              ))}</SelectContent>
            </Select>
          </div>
          {quote ? (
            <div className="space-y-2 text-sm text-forest/80">
              <p>{quote.quote.vcpus} vCPU · {quote.quote.memoryGb} GB RAM · {quote.quote.diskGb} GB disk · ${quote.quote.monthlyUsd}/month before tax</p>
              <p>Your first invoice is charged at Checkout. The final read-only sync targets under five minutes.</p>
              <p>Supported SSH keys, GitHub CLI credentials, and coding-agent logins transfer automatically. Terminal sessions, running processes, and packages installed with apt are excluded.</p>
            </div>
          ) : null}
          <Button disabled={pending} onClick={() => { void (quote ? checkout() : reviewQuote()); }}>
            {pending ? "Please wait…" : quote ? "Continue to Checkout" : "Review configuration"}
          </Button>
        </>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}

function upgradeErrorMessage(cause: unknown): string {
  if (cause instanceof Error && [
    "Checkout is already open. Use the original selection to continue.",
    "That configuration is unavailable. Try a different region or plan.",
  ].includes(cause.message)) return cause.message;
  return "Upgrade is unavailable. Try again in a moment.";
}
