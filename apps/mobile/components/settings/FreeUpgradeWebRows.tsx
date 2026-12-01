import { useState } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";
import {
  closestMatrixRegionSlug, MATRIX_HOSTED_BILLING_PLANS, MATRIX_HOSTED_BILLING_REGIONS,
  type MatrixHostedBillingPlanSlug, type MatrixHostedBillingRegionSlug, type FreeUpgradeQuote,
} from "@matrix-os/contracts";
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import { Linking } from "react-native";
import { SettingsRow } from "@/components/settings/SettingsSurface";
import { requestMobileUpgrade } from "@/lib/requests/settings";

export function FreeUpgradeWebRows() {
  const { userId, getToken } = useAuth();
  const [picker, setPicker] = useState<"plan" | "region" | null>(null);
  const [plan, setPlan] = useState<MatrixHostedBillingPlanSlug>("matrix_starter");
  const [region, setRegion] = useState<MatrixHostedBillingRegionSlug>(
    () => closestMatrixRegionSlug(Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  const [quote, setQuote] = useState<FreeUpgradeQuote | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const availability = useQuery({
    queryKey: ["mobile", "billing", "upgrade-availability", userId],
    enabled: Boolean(userId),
    queryFn: async () => requestMobileUpgrade.availability(getToken),
    retry: false,
  });

  async function next() {
    if (pending) return;
    setPicker(null);
    setPending(true);
    setError(false);
    try {
      if (quote) await Linking.openURL(await requestMobileUpgrade.checkout(getToken, quote));
      else setQuote(await requestMobileUpgrade.hold(getToken, plan, region));
    } catch (cause: unknown) {
      console.warn("[mobile] Free upgrade request failed", cause instanceof Error ? cause.name : typeof cause);
      if (quote) setQuote(null);
      setError(true);
    } finally {
      setPending(false);
    }
  }

  if (availability.data !== true) return <SettingsRow card title="More plans" detail={FREE_PLAN_COPY.morePlans} />;
  return (
    <>
      <SettingsRow card title="Upgrade plan"
        detail={MATRIX_HOSTED_BILLING_PLANS.find(item => item.slug === plan)?.label}
        onPress={pending ? undefined : () => setPicker(picker === "plan" ? null : "plan")} />
      {picker === "plan" ? MATRIX_HOSTED_BILLING_PLANS.map(item => (
        <SettingsRow card key={item.slug} title={item.label} onPress={() => {
          setPlan(item.slug);
          setPicker(null);
          setQuote(null);
        }} />
      )) : null}
      <SettingsRow card title="Upgrade region"
        detail={MATRIX_HOSTED_BILLING_REGIONS.find(item => item.slug === region)?.label}
        onPress={pending ? undefined : () => setPicker(picker === "region" ? null : "region")} />
      {picker === "region" ? MATRIX_HOSTED_BILLING_REGIONS.map(item => (
        <SettingsRow card key={item.slug} title={item.label} onPress={() => {
          setRegion(item.slug);
          setPicker(null);
          setQuote(null);
        }} />
      )) : null}
      {quote ? <>
        <SettingsRow card title="Your new computer"
          detail={`${quote.quote.vcpus} vCPU · ${quote.quote.memoryGb} GB RAM · ${quote.quote.diskGb} GB disk · $${quote.quote.monthlyUsd}/month before tax`} />
        <SettingsRow card title="Before you pay" detailNumberOfLines={8}
          detail="Stripe charges the first invoice immediately. The final sync targets under five read-only minutes. Supported SSH keys, GitHub CLI credentials, and coding-agent logins move with you. Running processes, open terminal sessions, and apt packages are excluded." />
      </> : null}
      <SettingsRow card title={pending ? "Please wait…" : quote ? "Continue to Checkout" : "Review configuration"}
        onPress={pending ? undefined : () => { void next(); }} />
      {error ? <SettingsRow card title="Upgrade is unavailable" detail="Try again in a moment." /> : null}
    </>
  );
}
