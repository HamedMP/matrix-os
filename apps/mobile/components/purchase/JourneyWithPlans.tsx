import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import type { MatrixBillingStatusV3, MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { AccountMenu } from "@/components/auth/AccountMenu";
import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { JourneyGate, type JourneyGateProps } from "@/components/JourneyGate";
import { appStoreBillingView, endedPlanCopy } from "@/lib/app-store/billing";
import { appStorePlanState } from "@/lib/app-store/paywall";
import { isAppStoreRuntime, type AppStoreSession } from "@/lib/app-store/storekit";
import type { JourneyFetchResult } from "@/lib/journey";
import { canDeleteAccountFrom, journeyScreen, type JourneyScreen } from "@/lib/journey-screen";
import { fetchAppStoreBillingStatus } from "@/lib/requests/app-store";
import { allowsExternalPurchaseLinks, purchaseMode } from "@/lib/store-policy";
import { withTimeLimit } from "@/lib/time-limit";
import { ChooseRegion } from "./ChooseRegion";
import { PaymentPausedScreen, PaywallStatusScreen } from "./PaywallStatusScreen";
import { PlansScreen } from "./PlansScreen";
import { usePaywall } from "./use-paywall";
import { useUnfinishedPlanCharge } from "./use-unfinished-plan-charge";

const SUPPORT_URL = "mailto:support@matrix-os.com";
/** The loading screen waits for this read, whose session token has no limit of its own. */
const BILLING_STATUS_LIMIT_MS = 15_000;
/** Screens billing status changes on every platform: the paid set-up and the region step. */
const STATUS_SCREENS: ReadonlySet<JourneyScreen["kind"]> = new Set(["set-up", "choose-region"]);
/** Screens with a paid-plan button, where the App Store build sells plans (Figma 3.1, 3.4, 3.7, J2). */
const PLAN_SCREENS: ReadonlySet<JourneyScreen["kind"]> = new Set(["set-up", "capacity", "invite-only", "no-plan"]);

export interface JourneyWithPlansProps extends Omit<JourneyGateProps, "onOpenPlans" | "paidPlan" | "endedPlan"> {
  session: AppStoreSession;
  /** Opens 6.1 once the screen offers plans, as Billing's See plans asks (7.3b). */
  openPlansOnArrival?: boolean;
}

/**
 * The journey gate with Native Mobile's paid plans (spec 2796): reads billing
 * status v3 where it changes a screen, offers 6.1 from 3.1, 3.4, 3.7 and "No
 * active plan" while this build may sell in the app, and asks for a region
 * when an App Store plan has none. After a purchase it starts the build.
 */
export function JourneyWithPlans(props: JourneyWithPlansProps) {
  const { result, session, setupError = null, onRetry, onSignOut = () => {}, onOpenUrl } = props;
  const [status, forgetStatus] = useBillingStatus(result, session, setupError);
  const paywall = usePaywall({
    session,
    // The plan is new: the status on hand says free, so the next screen waits for a fresh one.
    onPlanActive: () => {
      forgetStatus();
      onRetry();
    },
    onStartFree: onRetry,
  });
  const onContactSupport = () => onOpenUrl(SUPPORT_URL);
  const kind = result ? journeyScreen(result, { setupError, planLinks: false }).kind : null;
  // A plan Apple charged and the server has not confirmed (the app closed during
  // 6.4) is found before any screen that could start a free computer.
  const charge = useUnfinishedPlanCharge(session, kind !== null && PLAN_SCREENS.has(kind) && isAppStoreRuntime(), {
    found: (found) => {
      if (found.kind === "show") return paywall.showScreen(found.screen);
      forgetStatus();
      onRetry();
    },
  });
  // The free plan is one of 6.1's choices only from 3.1, where it can still be set up.
  const freeAvailable = kind === "set-up";
  const openPlans = () => void paywall.open({ freeAvailable });
  // Asked once: Back from 6.1 leaves the owner on the gate.
  const [plansOnArrival, setPlansOnArrival] = useState(props.openPlansOnArrival === true);
  const menu = (
    <AccountMenu
      onContactSupport={onContactSupport}
      onSignOut={onSignOut}
      onDeleteAccount={result && canDeleteAccountFrom(result) ? props.onDeleteAccount : undefined}
    />
  );

  if (paywall.view.step !== "closed") {
    return (
      <PaywallFlow
        paywall={paywall}
        freeAvailable={freeAvailable}
        onReload={openPlans}
        onSignOut={onSignOut}
        onContactSupport={onContactSupport}
        menu={menu}
      />
    );
  }

  if (charge.checking) return <JourneyGate {...props} result={null} />;
  return (
    <GateWithStatus
      gate={props}
      status={status}
      openPlans={openPlans}
      onOffersPlans={plansOnArrival ? () => { setPlansOnArrival(false); openPlans(); } : undefined}
      regionSlug={paywall.regionSlug}
      timeZone={paywall.timeZone}
      menu={menu}
      onContactSupport={onContactSupport}
    />
  );
}

/**
 * The journey screen as billing status shapes it: the paid set-up for a live
 * App Store plan, its region step, and the paid-plan buttons while this
 * build sells in the app.
 */
function GateWithStatus({ gate, status, openPlans, onOffersPlans, regionSlug, timeZone, menu, onContactSupport }: {
  gate: JourneyWithPlansProps;
  status: BillingStatusState;
  openPlans: () => void;
  onOffersPlans: (() => void) | undefined;
  /** The region picked on 6.1, kept for a restored plan that has none. */
  regionSlug: MatrixHostedBillingRegionSlug | null;
  timeZone: string | undefined;
  menu: ReactNode;
  onContactSupport: () => void;
}) {
  const { session, setupError = null, onRetry, ...rest } = gate;
  const billing = status.kind === "loaded" ? status.value : null;
  const choice = gateChoice(gate.result, setupError, billing);
  const offersPlans = status.kind !== "loading" && choice.kind === "journey" && choice.offersPlans;
  useEffect(() => {
    if (offersPlans) onOffersPlans?.();
  }, [offersPlans, onOffersPlans]);
  // Hold the loading screen until status says which screen this is, so a
  // paid owner never sees the free set-up and buttons never pop in.
  if (status.kind === "loading") return <JourneyGate {...rest} onRetry={onRetry} result={null} />;
  if (choice.kind === "region") {
    return (
      <ChooseRegion
        entitlement={choice.entitlement}
        session={session}
        preferred={regionSlug}
        timeZone={timeZone}
        onChosen={onRetry}
        onContactSupport={onContactSupport}
        menu={menu}
      />
    );
  }
  if (choice.kind === "payment-paused") return <PaymentPausedScreen onCheckAgain={onRetry} menu={menu} />;
  return (
    <JourneyGate
      {...rest}
      onRetry={onRetry}
      setupError={setupError}
      paidPlan={choice.paidPlan}
      endedPlan={endedPlanCopy(appStoreBillingView(billing), { canSubscribe: choice.offersPlans })}
      onOpenPlans={choice.offersPlans ? openPlans : undefined}
    />
  );
}

/**
 * Which screen billing status makes of the journey answer: the region step
 * of a live App Store plan; the paused plan, which the free set-up must not
 * stand in for (Apple retries a failed renewal and payment is fixed with
 * Apple); or the journey screen, with paid plans offered where this build sells.
 */
function gateChoice(result: JourneyFetchResult | null, setupError: string | null, billing: MatrixBillingStatusV3 | null):
  | { kind: "region"; entitlement: NonNullable<MatrixBillingStatusV3["entitlement"]> }
  | { kind: "payment-paused" }
  | { kind: "journey"; paidPlan: boolean; offersPlans: boolean } {
  const planState = appStorePlanState(billing);
  const paidPlan = planState === "live";
  const screen = result ? journeyScreen(result, { setupError, planLinks: allowsExternalPurchaseLinks(), paidPlan }).kind : null;
  if (screen === "choose-region" && paidPlan && billing?.entitlement) return { kind: "region", entitlement: billing.entitlement };
  if (planState === "payment-paused" && screen !== null && (STATUS_SCREENS.has(screen) || PLAN_SCREENS.has(screen))) {
    return { kind: "payment-paused" };
  }
  const sells = purchaseMode({ canPurchaseInApp: billing?.canPurchaseInApp }) === "app_store" && billing?.appStoreOffer != null;
  return { kind: "journey", paidPlan, offersPlans: sells && !paidPlan && screen !== null && PLAN_SCREENS.has(screen) };
}

/** 6.1 and the screens that stand in for it while the paywall is open. */
function PaywallFlow({ paywall, freeAvailable, onReload, onSignOut, onContactSupport, menu }: {
  paywall: ReturnType<typeof usePaywall>;
  freeAvailable: boolean;
  onReload: () => void;
  onSignOut: () => void;
  onContactSupport: () => void;
  menu: ReactNode;
}) {
  const { view } = paywall;
  if (view.step === "screen") {
    return (
      <PaywallStatusScreen
        screen={view.screen}
        actions={{
          onTryAgain: () => void paywall.buy(),
          onBackToPlans: paywall.backToPlans,
          onBack: paywall.close,
          onCheckAgain: () => void paywall.checkAgain(),
          onReload,
          onRestore: () => void paywall.restore(),
          onSignOut,
          onContactSupport,
          working: paywall.checking || paywall.busy !== null,
          menu,
        }}
      />
    );
  }
  if (view.step === "plans") {
    return (
      <PlansScreen
        plans={paywall.plans}
        pausedMachine={paywall.pausedMachine}
        freeAvailable={freeAvailable}
        freeBlocked={paywall.purchaseOutstanding}
        choice={paywall.choice}
        regionSlug={paywall.regionSlug}
        timeZone={paywall.timeZone}
        onChoose={paywall.choose}
        onChooseRegion={paywall.chooseRegion}
        onBuy={() => void paywall.buy()}
        onSetUpFree={paywall.setUpFree}
        onRestore={() => void paywall.restore()}
        onBack={paywall.close}
        busy={paywall.busy}
        menu={menu}
      />
    );
  }
  return <AuthStatusScreen testID="paywall-loading" busy title="Loading plans" body="This only takes a moment." menu={menu} />;
}

type BillingStatusState = { kind: "none" } | { kind: "loading" } | { kind: "loaded"; value: MatrixBillingStatusV3 | null };

/**
 * Billing status v3 for the journey answer on screen, read again with each
 * answer that needs it; the last answer stands meanwhile, so the screen does
 * not flash. A failed read is `null`: no paid plan is offered and the free
 * screens stay as they are. `forget` drops the last answer.
 */
function useBillingStatus(
  result: JourneyFetchResult | null,
  session: AppStoreSession,
  setupError: string | null,
): [BillingStatusState, () => void] {
  const kind = result ? journeyScreen(result, { setupError, planLinks: false }).kind : null;
  const needed = kind !== null && Platform.OS !== "web"
    && (STATUS_SCREENS.has(kind) || (isAppStoreRuntime() && PLAN_SCREENS.has(kind)));
  const [loaded, setLoaded] = useState<{ value: MatrixBillingStatusV3 | null } | null>(null);

  useEffect(() => {
    if (!needed || !result) return;
    let active = true;
    withTimeLimit(fetchAppStoreBillingStatus(session.getToken), BILLING_STATUS_LIMIT_MS).then(
      (value) => { if (active) setLoaded({ value }); },
      (error: unknown) => {
        console.warn("[mobile] billing status unavailable", error instanceof Error ? error.name : typeof error);
        if (active) setLoaded({ value: null });
      },
    );
    return () => { active = false; };
  }, [needed, result, session]);

  const forget = () => setLoaded(null);
  if (!needed) return [{ kind: "none" }, forget];
  return [loaded ? { kind: "loaded", value: loaded.value } : { kind: "loading" }, forget];
}
