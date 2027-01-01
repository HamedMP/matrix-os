import type { ReactElement, ReactNode } from "react";

import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { Button } from "@/components/ui/Button";
import { AlertIcon, ComputerIcon, GlobeIcon, HourglassIcon, LockIcon, RestorePurchasesIcon, WifiOffIcon } from "@/components/ui/icons";
import { openAppStoreSubscriptions } from "@/lib/app-store/manage";
import { BILLED_ON_WEB_COPY, LINKED_ELSEWHERE_COPY, NO_PLAN_FITS_COPY, PENDING_PURCHASE_COPY, UNCLEAR_PURCHASE_COPY, type PaywallScreen } from "@/lib/app-store/paywall";
import { isAppStoreRuntime } from "@/lib/app-store/storekit";

export interface PaywallStatusActions {
  /** 6.5: buy the same plan again. */
  onTryAgain: () => void;
  onBackToPlans: () => void;
  /** Leave the paywall for the screen it opened from. */
  onBack: () => void;
  /** 6.3, 6.4 once late, and a paused plan: ask the server whether the plan is live. */
  onCheckAgain: () => void;
  /** 6.7a and 6.7b: load the plans again. */
  onReload: () => void;
  onRestore: () => void;
  onSignOut: () => void;
  onContactSupport: () => void;
  /** A check or a restore is running from this screen. */
  working: boolean;
  menu: ReactNode;
}

type ScreenOf<K extends PaywallScreen["kind"]> = Extract<PaywallScreen, { kind: K }>;
type Renderers = { [K in PaywallScreen["kind"]]: (screen: ScreenOf<K>, actions: PaywallStatusActions) => ReactElement };

function Primary({ label, onPress, loading }: { label: string; onPress: () => void; loading?: boolean }) {
  return <Button label={label} size="large" fullWidth loading={loading} onPress={onPress} />;
}

function Secondary({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Button label={label} variant="outline" size="large" fullWidth disabled={disabled} onPress={onPress} />;
}

function Tertiary({ label, onPress }: { label: string; onPress: () => void }) {
  return <Button label={label} variant="text" fullWidth onPress={onPress} />;
}

const SCREENS: Renderers = {
  waiting: ({ late }, actions) => (
    // Nothing is charged yet, so 6.1 is a safe way back.
    <AuthStatusScreen
      testID="paywall-waiting"
      icon={HourglassIcon}
      title={PENDING_PURCHASE_COPY.title}
      body={`${PENDING_PURCHASE_COPY.body} We’ll start building your computer then.`}
      menu={actions.menu}
      actions={
        <>
          <Primary label="Check again" loading={actions.working} onPress={actions.onCheckAgain} />
          <Secondary label="Back to plans" disabled={actions.working} onPress={actions.onBackToPlans} />
          {late ? <Tertiary label="Contact support" onPress={actions.onContactSupport} /> : null}
        </>
      }
    />
  ),
  confirming: ({ late }, actions) => late ? (
    // Apple has charged: no way from here leads to the free set-up.
    <AuthStatusScreen
      testID="paywall-confirming-late"
      icon={HourglassIcon}
      title="Still confirming your purchase"
      body="Your payment went through, but it hasn’t reached your account yet. Matrix tries again each time you open the app. If it doesn’t finish soon, contact support."
      menu={actions.menu}
      actions={
        <>
          <Primary label="Check again" loading={actions.working} onPress={actions.onCheckAgain} />
          <Secondary label="Contact support" onPress={actions.onContactSupport} />
        </>
      }
    />
  ) : (
    // Apple has charged: the app keeps asking until the server confirms.
    <AuthStatusScreen
      testID="paywall-confirming"
      busy
      title="Confirming your purchase"
      body="Your payment went through. This only takes a few seconds."
      menu={actions.menu}
    />
  ),
  failed: ({ message }, actions) => (
    <AuthStatusScreen
      testID="paywall-failed"
      icon={AlertIcon}
      tone="danger"
      title="Purchase didn’t go through"
      body={message ?? "You haven’t been charged. Try again, or go back and pick another plan."}
      menu={actions.menu}
      actions={
        <>
          <Primary label="Try again" onPress={actions.onTryAgain} />
          <Secondary label="Back to plans" onPress={actions.onBackToPlans} />
        </>
      }
    />
  ),
  unclear: (_screen, actions) => (
    // StoreKit's error can't tell whether Apple charged: a late charge starts the plan on its own.
    <AuthStatusScreen
      testID="paywall-unclear"
      icon={AlertIcon}
      tone="danger"
      title={UNCLEAR_PURCHASE_COPY.title}
      body={UNCLEAR_PURCHASE_COPY.plan}
      menu={actions.menu}
      actions={
        <>
          <Primary label="Try again" onPress={actions.onTryAgain} />
          <Secondary label="Back to plans" onPress={actions.onBackToPlans} />
        </>
      }
    />
  ),
  "linked-elsewhere": (_screen, actions) => (
    <AuthStatusScreen
      testID="paywall-linked-elsewhere"
      icon={AlertIcon}
      tone="danger"
      title={LINKED_ELSEWHERE_COPY.title}
      body={LINKED_ELSEWHERE_COPY.body}
      menu={actions.menu}
      actions={
        <>
          <Primary label="Use another account" onPress={actions.onSignOut} />
          <Secondary label="Contact support" onPress={actions.onContactSupport} />
        </>
      }
    />
  ),
  "plans-unavailable": (_screen, actions) => (
    <AuthStatusScreen
      testID="paywall-plans-unavailable"
      icon={WifiOffIcon}
      title="Plans didn’t load"
      body="We couldn’t reach the App Store. Check your connection and try again."
      menu={actions.menu}
      actions={
        <>
          <Primary label="Try again" loading={actions.working} onPress={actions.onReload} />
          <Secondary label="Back" onPress={actions.onBack} />
        </>
      }
    />
  ),
  "purchases-off": (_screen, actions) => (
    // The server's `canPurchaseInApp` is false for this account (capability or rollout flag).
    <AuthStatusScreen
      testID="paywall-purchases-off"
      icon={LockIcon}
      title="Purchases are turned off"
      body="In-app purchases aren’t available for this account right now. Check again later."
      menu={actions.menu}
      actions={
        <>
          <Primary label="Check again" loading={actions.working} onPress={actions.onReload} />
          <Secondary label="Back" onPress={actions.onBack} />
        </>
      }
    />
  ),
  "billed-elsewhere": (_screen, actions) => (
    // Read-only, as 6.8: no price, no purchase and no link out (guideline 3.1.1).
    <AuthStatusScreen
      testID="paywall-billed-elsewhere"
      icon={GlobeIcon}
      title={BILLED_ON_WEB_COPY.title}
      body={BILLED_ON_WEB_COPY.body}
      menu={actions.menu}
      actions={<Secondary label="Back" onPress={actions.onBack} />}
    />
  ),
  "needs-support": (_screen, actions) => (
    <AuthStatusScreen
      testID="paywall-needs-support"
      icon={AlertIcon}
      tone="danger"
      title="We couldn’t finish your purchase"
      body="Apple took the payment, but we couldn’t apply it to this account. Contact support and we’ll sort it out."
      menu={actions.menu}
      actions={
        <>
          <Primary label="Contact support" onPress={actions.onContactSupport} />
          <Secondary label="Back to plans" onPress={actions.onBackToPlans} />
        </>
      }
    />
  ),
  "needs-restore": (_screen, actions) => (
    <AuthStatusScreen
      testID="paywall-needs-restore"
      icon={RestorePurchasesIcon}
      title="Restore your purchase"
      body="Apple has a purchase this account hasn’t claimed yet. Restore purchases to use it here."
      menu={actions.menu}
      actions={
        <>
          <Primary label="Restore purchases" loading={actions.working} onPress={actions.onRestore} />
          <Secondary label="Back to plans" disabled={actions.working} onPress={actions.onBackToPlans} />
        </>
      }
    />
  ),
  "no-plan-fits": (_screen, actions) => (
    <AuthStatusScreen
      testID="paywall-no-plan-fits"
      icon={ComputerIcon}
      title={NO_PLAN_FITS_COPY.title}
      body={NO_PLAN_FITS_COPY.body}
      menu={actions.menu}
      actions={
        <>
          <Primary label="Contact support" onPress={actions.onContactSupport} />
          <Secondary label="Back" onPress={actions.onBack} />
        </>
      }
    />
  ),
};

/** The full screens that stand in for 6.1 after a purchase or a failed load (6.3–6.8). */
export function PaywallStatusScreen({ screen, actions }: { screen: PaywallScreen; actions: PaywallStatusActions }) {
  const render = SCREENS[screen.kind] as (screen: PaywallScreen, actions: PaywallStatusActions) => ReactElement;
  return <>{render(screen, actions)}</>;
}

/**
 * Apple is retrying a failed renewal after its grace period: the plan gives
 * no computer until payment is fixed with Apple, and the free set-up does
 * not stand in for it.
 */
export function PaymentPausedScreen({ onCheckAgain, menu }: { onCheckAgain: () => void; menu: ReactNode }) {
  const appStore = isAppStoreRuntime();
  return (
    <AuthStatusScreen
      testID="paywall-payment-paused"
      icon={AlertIcon}
      tone="danger"
      title="Your App Store payment didn’t go through"
      body={appStore
        ? "Apple couldn’t renew your plan. Update your payment method with Apple to keep using your computer."
        : "Apple couldn’t renew your plan. Update your payment method in your Apple Account’s subscriptions to keep using your computer."}
      menu={menu}
      actions={
        <>
          {appStore ? <Primary label="Manage subscription" onPress={() => void openAppStoreSubscriptions()} /> : null}
          <Secondary label="Check again" onPress={onCheckAgain} />
        </>
      }
    />
  );
}
