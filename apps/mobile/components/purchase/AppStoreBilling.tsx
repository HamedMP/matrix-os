import type { ReactNode } from "react";
import { useState } from "react";
import { ActivityIndicator, Alert, Text, View } from "react-native";
import { useAuth } from "@clerk/clerk-expo";
import { useNavigationContainerRef } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { FreePlanIncludes } from "@/components/journey/FreePlanIncludes";
import { SettingsGroup, SettingsPage, SettingsRow } from "@/components/settings/SettingsSurface";
import { Button, Icon, SectionLabel, Spacer } from "@/components/ui";
import { AlertIcon, ChangePlanIcon, CreditCardIcon, CreditIcon, ExternalLinkIcon, PauseIcon, RestorePurchasesIcon } from "@/components/ui/icons";
import {
  appStoreBillingView,
  billingDate,
  changePlanChoices,
  changePlanDetail,
  currentPlanOf,
  purchaseAlert,
  runningMachineLine,
  type AppStoreBillingView,
} from "@/lib/app-store/billing";
import { openAppStoreSubscriptions } from "@/lib/app-store/manage";
import { afterRestore } from "@/lib/app-store/paywall";
import { priceLabel } from "@/lib/app-store/plans";
import { restoreAppStorePurchases } from "@/lib/app-store/restore";
import { showPlansFromBilling } from "@/lib/app-store/see-plans";
import { useAppStoreBilling } from "@/lib/queries/use-app-store-billing";
import { useMatrixCreditBalance } from "@/lib/queries/use-matrix-credit-balance";
import { askToClaimPurchases } from "./ask-to-claim";
import { showPurchaseResult } from "./show-purchase-result";
import { BuyCreditSheet } from "./BuyCreditSheet";
import { ChangePlanSheet } from "./ChangePlanSheet";

type Billing = ReturnType<typeof useAppStoreBilling>;
type SubscriberView = Extract<AppStoreBillingView, { kind: "app_store" }>;
type ElsewhereView = Extract<AppStoreBillingView, { kind: "elsewhere" }>;

/** Settings › Billing on iOS for an owner whose plan status v2 names (Figma 6.8, 7.1–7.4). */
export function AppStoreBilling({ view, billing }: { view: AppStoreBillingView; billing: Billing }) {
  if (view.kind === "app_store") return <SubscriberBilling view={view} billing={billing} />;
  if (view.kind === "free") return <FreeBilling billing={billing} />;
  return <ElsewhereBilling view={view} />;
}

/** 7.3a at the top of Settings, as on Billing. Nothing for any other plan or platform. */
export function AppStoreSettingsBanner() {
  const billing = useAppStoreBilling({ prices: false });
  const view = appStoreBillingView(billing.status);
  if (view?.kind !== "app_store" || view.state !== "grace") return null;
  const manage = () => void openAppStoreSubscriptions().then(() => billing.refetch());
  return <GraceBanner planLabel={view.planLabel} until={billingDate(view.entitlement.gracePeriodEndsAt)} onUpdate={manage} />;
}

/** 7.1, 7.3a and 7.3b: a plan Apple bills. */
function SubscriberBilling({ view, billing }: { view: SubscriberView; billing: Billing }) {
  const { entitlement, planLabel, state } = view;
  const restore = useRestore(billing);
  const [sheet, setSheet] = useState<"change" | "credit" | null>(null);
  const { choices, packs } = subscriberOffers(view, billing);
  const manage = () => void openAppStoreSubscriptions().then(() => billing.refetch());

  return (
    <SettingsPage>
      <SubscriberBanner view={view} onUpdate={manage} />
      <SectionLabel>Plan</SectionLabel>
      <Spacer size="sm" />
      <SubscriberPlanCard view={view} products={billing.products} />
      <Spacer size="xl" />
      <SectionLabel>Subscription</SectionLabel>
      <Spacer size="sm" />
      <SettingsGroup>
        <SettingsRow
          title="Manage subscription"
          detail="Cancel or update payment in the App Store"
          icon={CreditCardIcon}
          trailing={<LinkOut />}
          accessibilityLabel="Manage subscription"
          onPress={manage}
        />
        {choices.length > 0 ? (
          <SettingsRow
            title="Change plan"
            detail={changePlanDetail(choices)}
            icon={ChangePlanIcon}
            accessibilityLabel="Change plan"
            onPress={() => setSheet("change")}
          />
        ) : null}
        <RestoreRow restore={restore} />
      </SettingsGroup>
      {packs.length > 0 ? <CreditSection onBuy={() => setSheet("credit")} /> : null}
      {choices.length > 0 ? (
        <ChangePlanSheet
          visible={sheet === "change"}
          choices={choices}
          entitlement={entitlement}
          session={billing.session}
          onClose={() => setSheet(null)}
          onChanged={() => void billing.refetch()}
        />
      ) : null}
      {packs.length > 0 ? (
        <BuyCreditSheet visible={sheet === "credit"} packs={packs} session={billing.session} onClose={() => setSheet(null)} />
      ) : null}
    </SettingsPage>
  );
}

/** What a live plan may buy here: other plans that fit the computer, and credit. Nothing during 7.3a, a paused payment or 7.3b. */
function subscriberOffers({ entitlement, state }: SubscriberView, billing: Billing) {
  if (state !== "live" || !billing.canPurchase) return { choices: [], packs: [] };
  return {
    choices: changePlanChoices(entitlement, billing.products),
    packs: billing.products?.creditPacks ?? [],
  };
}

function SubscriberBanner({ view, onUpdate }: { view: SubscriberView; onUpdate: () => void }) {
  if (view.state === "grace") {
    return <GraceBanner planLabel={view.planLabel} until={billingDate(view.entitlement.gracePeriodEndsAt)} onUpdate={onUpdate} />;
  }
  if (view.state === "paused") return <PausedBanner planLabel={view.planLabel} onUpdate={onUpdate} />;
  if (view.state !== "ended") return null;
  // Apple leaves renewal on for a subscription that stopped because a payment failed.
  const why = view.entitlement.appStore?.autoRenew
    ? "Apple couldn’t take the payment, so the subscription stopped."
    : "The subscription ended.";
  return <EndedBanner planLabel={view.planLabel} body={`${why} Your computer is paused until you subscribe again.`} />;
}

function SubscriberPlanCard({ view, products }: { view: SubscriberView; products: Billing["products"] }) {
  const plan = currentPlanOf(view.entitlement, products);
  const ended = view.state === "ended";
  return (
    <PlanCard
      title={view.planLabel}
      price={plan && !ended ? priceLabel(plan.displayPrice) : undefined}
      tag={ended ? "Ended" : view.state === "paused" ? "Paused" : undefined}
      // The computer as it runs: a plan change does not resize it.
      machine={runningMachineLine(view.entitlement) ?? undefined}
      facts={subscriberFacts(view)}
    />
  );
}

function subscriberFacts({ state, entitlement }: SubscriberView): Array<[string, string]> {
  const appStore = entitlement.appStore;
  const renewal = billingDate(appStore?.expiresAt);
  const facts: Array<[string, string]> = [];
  if (state === "live" && renewal) facts.push([appStore?.autoRenew ? "Renews" : "Ends", renewal]);
  const due = billingDate(entitlement.gracePeriodEndsAt);
  if (state === "grace" && due) facts.push(["Payment due", due]);
  const ended = billingDate(entitlement.effectiveUntil ?? appStore?.expiresAt);
  if (state === "ended" && ended) facts.push(["Ended", ended]);
  facts.push(["Billed by", "App Store"]);
  return facts;
}

/** 7.4: the free plan. Paid plans stay hidden until free-to-paid upgrade exists (ENG-606). */
function FreeBilling({ billing }: { billing: Billing }) {
  const restore = useRestore(billing);
  return (
    <SettingsPage>
      <SectionLabel>Plan</SectionLabel>
      <Spacer size="sm" />
      <PlanCard title="Free" price="$0" facts={[]}>
        <FreePlanIncludes />
      </PlanCard>
      <Spacer size="xl" />
      <SectionLabel>Purchases</SectionLabel>
      <Spacer size="sm" />
      <SettingsGroup>
        <RestoreRow restore={restore} />
      </SettingsGroup>
    </SettingsPage>
  );
}

/**
 * 6.8: billed on the web, or granted by Matrix (shown without who bills it).
 * Read-only: no price, purchase or link (guideline 3.1.1). An ended plan
 * sends the owner to plans, as 7.3b.
 */
function ElsewhereBilling({ view }: { view: ElsewhereView }) {
  return (
    <SettingsPage>
      {view.ended ? <EndedBanner planLabel={view.planLabel} body="Your computer is paused until you choose a plan." /> : null}
      <SectionLabel>Plan</SectionLabel>
      <Spacer size="sm" />
      <PlanCard
        title={view.planLabel}
        tag={view.ended ? "Ended" : undefined}
        facts={view.billedOnWeb ? [["Billed by", "Outside the App Store"]] : []}
      />
      <Spacer size="md" />
      <Text style={styles.note}>
        {view.billedOnWeb ? "This plan is billed on the web, so it can’t be changed in this app." : "This plan can’t be changed in this app."}
      </Text>
    </SettingsPage>
  );
}

function PlanCard({ title, price, tag, machine, facts, children }: {
  title: string;
  price?: string;
  tag?: string;
  machine?: string;
  facts: Array<[string, string]>;
  children?: ReactNode;
}) {
  return (
    <View testID="billing-plan-card" style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={styles.titleRow}>
          <Text style={styles.planTitle}>{title}</Text>
          {price ? <Text style={styles.price}>{price}</Text> : null}
          {tag ? <Text style={styles.tag}>{tag}</Text> : null}
        </View>
        {machine ? <Text style={styles.subtle}>{machine}</Text> : null}
        {children}
      </View>
      {facts.map(([label, value]) => (
        <View key={label} style={styles.fact}>
          <Text style={styles.subtle}>{label}</Text>
          <Text style={styles.factValue}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

/** 7.3a: Apple's billing grace period. The plan still works. */
function GraceBanner({ planLabel, until, onUpdate }: { planLabel: string; until: string | null; onUpdate: () => void }) {
  return (
    <Banner
      tone="danger"
      icon={AlertIcon}
      title="Apple couldn’t renew your plan"
      body={until
        ? `Update your payment method in the App Store by ${until} to keep ${planLabel}. Your computer keeps running until then.`
        : `Update your payment method in the App Store to keep ${planLabel}.`}
      action={<Button label="Update payment method" fullWidth onPress={onUpdate} />}
    />
  );
}

/** Apple's billing retry after the grace period: the plan stands, but gives no computer until payment is fixed. */
function PausedBanner({ planLabel, onUpdate }: { planLabel: string; onUpdate: () => void }) {
  return (
    <Banner
      tone="danger"
      icon={AlertIcon}
      title="Your App Store payment didn’t go through"
      body={`Your computer is paused. Update your payment method in the App Store to keep ${planLabel}.`}
      action={<Button label="Update payment method" fullWidth onPress={onUpdate} />}
    />
  );
}

/** 7.3b: the plan ended. See plans opens 6.1 on the journey gate (J2). */
function EndedBanner({ planLabel, body }: { planLabel: string; body: string }) {
  // Billing is a page above the shell, where an href to `/` only finds the chat screen.
  const navigation = useNavigationContainerRef();
  const { userId } = useAuth();
  return (
    <Banner
      icon={PauseIcon}
      title={`Your ${planLabel} plan has ended`}
      body={body}
      action={<Button label="See plans" fullWidth onPress={() => void showPlansFromBilling(navigation, userId)} />}
    />
  );
}

function Banner({ tone = "neutral", icon, title, body, action }: {
  tone?: "neutral" | "danger";
  icon: typeof AlertIcon;
  title: string;
  body: string;
  action: ReactNode;
}) {
  const { theme } = useUnistyles();
  const danger = tone === "danger";
  return (
    <>
      <View accessibilityRole="summary" style={[styles.banner, danger && styles.bannerDanger]}>
        <View style={styles.bannerTitleRow}>
          <Icon icon={icon} size={16} color={danger ? theme.v2.colors.danger : theme.v2.colors.textDefault} />
          <Text style={styles.bannerTitle}>{title}</Text>
        </View>
        <Text style={styles.bannerBody}>{body}</Text>
        {action}
      </View>
      <Spacer size="xl" />
    </>
  );
}

/** "Matrix AI credit": the balance and Buy credit (7.1). */
function CreditSection({ onBuy }: { onBuy: () => void }) {
  const credit = useMatrixCreditBalance();
  return (
    <>
      <Spacer size="xl" />
      <SectionLabel>Matrix AI credit</SectionLabel>
      <Spacer size="sm" />
      <SettingsRow
        card
        title={credit.label ? `${credit.label} left` : "Matrix AI credit"}
        detail="Credit doesn’t expire"
        icon={CreditIcon}
        trailing={<Button label="Buy credit" onPress={onBuy} />}
      />
    </>
  );
}

function LinkOut() {
  const { theme } = useUnistyles();
  return <Icon icon={ExternalLinkIcon} size={18} color={theme.v2.appColors.muted} />;
}

type Restore = ReturnType<typeof useRestore>;

function RestoreRow({ restore }: { restore: Restore }) {
  const { theme } = useUnistyles();
  return (
    <SettingsRow
      title="Restore purchases"
      detail="Use a subscription you already bought"
      icon={RestorePurchasesIcon}
      accessibilityLabel="Restore purchases"
      trailing={restore.running ? <ActivityIndicator color={theme.v2.appColors.ink} /> : null}
      onPress={restore.run}
    />
  );
}

/**
 * Restore purchases (J7) from Billing: asks, naming this account, before it
 * links a purchase that has none, says what happened, then reads the plan
 * again. A charge Apple took that this account couldn't take offers Contact
 * support.
 */
function useRestore(billing: Billing) {
  const [running, setRunning] = useState(false);
  async function restore() {
    if (running) return;
    setRunning(true);
    const { session } = billing;
    const step = afterRestore(await restoreAppStorePurchases(session, { confirmClaim: () => askToClaimPurchases(session) }));
    setRunning(false);
    // A no to linking changes nothing.
    if (step.kind === "stay") return;
    // Something was restored to this account (a plan or credit); Billing shows which once status answers.
    if (step.kind === "check-plan") Alert.alert("Purchases restored", "Your App Store purchases are on this account.");
    else if (step.kind === "show" && step.screen.kind === "needs-support") showPurchaseResult({ kind: "support", ...purchaseAlert(step.screen) });
    else if (step.kind === "show") {
      const { title, message } = purchaseAlert(step.screen);
      Alert.alert(title, message);
    } else Alert.alert(step.title, step.message);
    void billing.refetch();
  }
  return { running, run: () => void restore() };
}

const styles = StyleSheet.create((theme) => ({
  card: {
    borderRadius: theme.v2.radius.card,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderSubtle,
    backgroundColor: theme.v2.colors.background,
    overflow: "hidden",
  },
  cardHeader: {
    gap: theme.v2.space[4],
    padding: theme.v2.space[14],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  planTitle: {
    ...theme.v2.text.headline,
    flex: 1,
    color: theme.v2.colors.textDefault,
  },
  price: {
    ...theme.v2.text.bodySemiBold,
    color: theme.v2.colors.textDefault,
  },
  tag: {
    ...theme.v2.text.micro,
    paddingHorizontal: theme.v2.space[6],
    paddingVertical: theme.v2.space[2],
    borderRadius: theme.v2.radius.tag,
    overflow: "hidden",
    color: theme.v2.colors.textSubtle,
    backgroundColor: theme.v2.colors.card,
  },
  subtle: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  fact: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: theme.v2.space[12],
    paddingHorizontal: theme.v2.space[14],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.v2.colors.borderSubtle,
  },
  factValue: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textDefault,
  },
  note: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textSubtle,
  },
  banner: {
    gap: theme.v2.space[10],
    padding: theme.v2.space[14],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.card,
  },
  bannerDanger: {
    backgroundColor: theme.v2.colors.dangerSurface,
  },
  bannerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  bannerTitle: {
    ...theme.v2.text.bodySemiBold,
    flex: 1,
    color: theme.v2.colors.textDefault,
  },
  bannerBody: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.textDefault,
  },
}));
