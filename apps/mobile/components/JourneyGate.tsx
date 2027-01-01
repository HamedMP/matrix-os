import type { ReactElement, ReactNode } from "react";
import { Text, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";

import { AccountMenu } from "@/components/auth/AccountMenu";
import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { FreePlanIncludes } from "@/components/journey/FreePlanIncludes";
import { journeyScreenEnter, journeyScreenExit } from "@/components/journey/journey-motion";
import { StartupLoading } from "@/components/StartupScreen";
import { Button } from "@/components/ui/Button";
import { AlertIcon, ClockIcon, ComputerIcon, GlobeIcon, LockIcon, TicketIcon, WifiOffIcon } from "@/components/ui/icons";
import type { JourneyFetchResult } from "@/lib/journey";
import { canDeleteAccountFrom, journeyScreen, type JourneyScreen } from "@/lib/journey-screen";
import { allowsExternalPurchaseLinks } from "@/lib/store-policy";

const SUPPORT_URL = "mailto:support@matrix-os.com";

export interface JourneyGateProps {
  /** null while the first fetch is in flight. */
  result: JourneyFetchResult | null;
  /** Start or retry the build. Never used to re-check a connection. */
  onRetry: () => void;
  onOpenUrl: (url: string) => void;
  /** Re-fetch the journey (no side effects). */
  onRefresh?: () => void;
  /** Clear the local Clerk session so the user can sign in again. */
  onSignOut?: () => void;
  /** Open account deletion. Offered once the account is known. */
  onDeleteAccount?: () => void;
  working?: boolean;
  /** Fixed copy explaining why the last build start was refused; never server text. */
  setupError?: string | null;
  /**
   * Opens 6.1 "Choose your computer". Given only while this build may sell
   * plans in the app (`purchaseMode` is `app_store`); without it no screen
   * shows a plan or a purchase action.
   */
  onOpenPlans?: () => void;
  /** Billing status names an App Store plan: set up the plan's computer, not a free one. */
  paidPlan?: boolean;
  /** Billing status says the owner's App Store plan ended: its words stand in for "No active plan". */
  endedPlan?: { title: string; body: string } | null;
}

type GateContext = {
  onRetry: () => void;
  onRefresh: () => void;
  onSignOut: () => void;
  onContactSupport: () => void;
  onOpenUrl: (url: string) => void;
  working: boolean;
  /** The ··· account menu for screens that show it. */
  menu: ReactNode;
  onOpenPlans?: () => void;
  endedPlan: JourneyGateProps["endedPlan"];
};

type ScreenOf<K extends JourneyScreen["kind"]> = Extract<JourneyScreen, { kind: K }>;
type ScreenRenderers = { [K in JourneyScreen["kind"]]: (screen: ScreenOf<K>, gate: GateContext) => ReactElement };

function SetupError({ message }: { message: string }) {
  return (
    <Text accessibilityRole="alert" testID="journey-setup-error" style={styles.error}>
      {message}
    </Text>
  );
}

function Primary({ label, testID, onPress, loading }: { label: string; testID: string; onPress: () => void; loading?: boolean }) {
  return <Button label={label} testID={testID} size="large" fullWidth loading={loading} onPress={onPress} />;
}

function Secondary({ label, testID, onPress }: { label: string; testID: string; onPress: () => void }) {
  return <Button label={label} testID={testID} variant="outline" size="large" fullWidth onPress={onPress} />;
}

/** "See paid plans" / "Choose a paid plan": shown only where the build sells plans in the app. */
function PlansButton({ label, gate }: { label: string; gate: GateContext }) {
  return gate.onOpenPlans ? <Secondary label={label} testID="journey-open-paid-plans" onPress={gate.onOpenPlans} /> : null;
}

const SCREENS: ScreenRenderers = {
  "sign-in-again": (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-sign-in-again"
      icon={LockIcon}
      title="Please sign in again"
      body="Your session ended. Your computer, chats and apps are safe."
      actions={<Primary label="Sign in again" testID="journey-sign-in" onPress={gate.onSignOut} />}
    />
  ),
  unreachable: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-unreachable"
      icon={WifiOffIcon}
      title="Can’t reach Matrix"
      body="Check your internet connection, then try again."
      menu={gate.menu}
      actions={<Primary label="Try again" testID="journey-check-connection" onPress={gate.onRefresh} />}
    />
  ),
  "unknown-state": (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-unknown-state"
      icon={AlertIcon}
      tone="danger"
      title="We can’t show your setup"
      body="Try again. If this keeps happening, update the app or contact support."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Try again" testID="journey-refresh" onPress={gate.onRefresh} />
          <Secondary label="Contact support" testID="journey-support" onPress={gate.onContactSupport} />
        </>
      }
    />
  ),
  "invite-only": (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-invite-only"
      icon={TicketIcon}
      title="Free computers are invite-only for now"
      body="Your account is ready. Check again later, or sign in with the account your invite was sent to."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
          <PlansButton label="Choose a paid plan" gate={gate} />
          <Secondary label="Use another account" testID="journey-sign-out" onPress={gate.onSignOut} />
        </>
      }
    />
  ),
  "no-plan": (_screen, gate) => (
    // Store builds: local, neutral copy only, with nothing that points at
    // paying outside the app.
    <AuthStatusScreen
      testID="journey-no-plan"
      icon={ComputerIcon}
      title={gate.endedPlan?.title ?? "No active plan"}
      body={gate.endedPlan?.body
        ?? "This account doesn’t have an active Matrix computer plan. If you expected access, check again or sign in with another account."}
      menu={gate.menu}
      actions={
        gate.onOpenPlans ? (
          <>
            <Primary label="Choose a plan" testID="journey-open-paid-plans" onPress={gate.onOpenPlans} />
            <Secondary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
            <Secondary label="Use another account" testID="journey-sign-out" onPress={gate.onSignOut} />
          </>
        ) : (
          <>
            <Primary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
            <Secondary label="Use another account" testID="journey-sign-out" onPress={gate.onSignOut} />
          </>
        )
      }
    />
  ),
  "choose-plan": ({ plansUrl }, gate) => (
    <AuthStatusScreen
      testID="journey-choose-plan"
      icon={ComputerIcon}
      title="Choose your plan"
      body="Choose a plan to create your Matrix computer, then check again here."
      menu={gate.menu}
      actions={
        <>
          {plansUrl ? <Primary label="View plans" testID="journey-open-plans" onPress={() => gate.onOpenUrl(plansUrl)} /> : null}
          {/* Always a way forward: the user picks a plan, then re-checks. */}
          <Secondary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
        </>
      }
    />
  ),
  settling: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-settling"
      busy
      title="Activating your subscription"
      body="This usually takes a moment. Your computer starts building once it’s done."
      menu={gate.menu}
    />
  ),
  "settling-delayed": (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-settling-delayed"
      icon={ClockIcon}
      title="Taking longer than expected"
      body="Your payment is taking longer than usual to confirm. Contact support if this doesn’t clear up soon."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Contact support" testID="journey-support" onPress={gate.onContactSupport} />
          <Secondary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
        </>
      }
    />
  ),
  "set-up": ({ error, paid }, gate) => (
    <AuthStatusScreen
      testID="journey-set-up"
      icon={ComputerIcon}
      title={paid ? "Set up your computer" : "Set up your free computer"}
      body={paid ? "Your plan is active. Set up your computer to start using it." : "Your account is ready. No card needed."}
      menu={gate.menu}
      actions={
        <>
          <Primary
            label={error ? "Try again" : "Set up"}
            testID="journey-start"
            loading={gate.working}
            onPress={gate.onRetry}
          />
          {paid ? null : <PlansButton label="See paid plans" gate={gate} />}
        </>
      }
    >
      {paid ? null : <FreePlanIncludes />}
      {error ? <SetupError message={error} /> : null}
    </AuthStatusScreen>
  ),
  "choose-region": (_screen, gate) => (
    // The region step itself needs the plan's regions from billing status;
    // until they load, the owner checks again here.
    <AuthStatusScreen
      testID="journey-choose-region"
      icon={GlobeIcon}
      title="Choose where your computer runs"
      body="Your plan is active. Check again to pick the region your computer runs in."
      menu={gate.menu}
      actions={<Primary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />}
    />
  ),
  capacity: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-capacity"
      icon={ClockIcon}
      title="Free computers are at capacity"
      body="Your account is ready. Try again in a few minutes."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Try again" testID="journey-start" loading={gate.working} onPress={gate.onRetry} />
          <PlansButton label="Choose a paid plan" gate={gate} />
        </>
      }
    />
  ),
  "finish-on-web": (_screen, gate) => (
    // A paid plan chooses what to install on its computer on the web. The app
    // has no link out; the user comes back and checks again.
    <AuthStatusScreen
      testID="journey-finish-on-web"
      icon={GlobeIcon}
      title="Finish setup on the web"
      body="Your plan is active. Choose what to install on your computer in Matrix on the web, then check again here."
      menu={gate.menu}
      actions={<Primary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />}
    />
  ),
  building: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-building"
      busy
      title="Building your computer"
      body="This can take a few minutes. It keeps building if you close the app, and opens here when it’s ready."
      menu={gate.menu}
    />
  ),
  starting: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-starting"
      busy
      title="Starting your computer"
      body="It opens here when it’s ready. You can close the app while you wait."
      menu={gate.menu}
    />
  ),
  "setup-failed": ({ error }, gate) => (
    <AuthStatusScreen
      testID="journey-setup-failed"
      icon={AlertIcon}
      tone="danger"
      title="Setup didn’t finish"
      body="Something went wrong while building your computer. Try again."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Try again" testID="journey-retry" loading={gate.working} onPress={gate.onRetry} />
          <Secondary label="Contact support" testID="journey-support" onPress={gate.onContactSupport} />
        </>
      }
    >
      {error ? <SetupError message={error} /> : null}
    </AuthStatusScreen>
  ),
  "needs-attention": (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-needs-attention"
      icon={AlertIcon}
      tone="danger"
      title="Setup needs attention"
      body="We couldn’t finish setting up your computer. Contact support so we can help."
      menu={gate.menu}
      actions={
        <>
          <Primary label="Contact support" testID="journey-support" onPress={gate.onContactSupport} />
          <Secondary label="Check again" testID="journey-refresh" onPress={gate.onRefresh} />
        </>
      }
    />
  ),
  connecting: (_screen, gate) => (
    <AuthStatusScreen
      testID="journey-connecting"
      busy
      title="Connecting to your computer"
      body="This only takes a few seconds."
      menu={gate.menu}
    />
  ),
};

function renderScreen<K extends JourneyScreen["kind"]>(screen: ScreenOf<K>, gate: GateContext): ReactElement {
  return (SCREENS[screen.kind] as (screen: ScreenOf<K>, gate: GateContext) => ReactElement)(screen, gate);
}

/**
 * Renders the user's onboarding phase on mobile (spec 092): setting up a free
 * computer, waiting for it, and recovering when that fails. `first_run` and
 * `ready` show "Connecting" while the caller hands off to the shell.
 */
export function JourneyGate({
  result,
  onRetry,
  onOpenUrl,
  onRefresh = () => {},
  onSignOut = () => {},
  onDeleteAccount,
  working = false,
  setupError = null,
  onOpenPlans,
  paidPlan = false,
  endedPlan = null,
}: JourneyGateProps) {
  // The first answer is still on its way: hold the startup screen rather than
  // switching to a loading layout of its own for a moment.
  if (!result) {
    return (
      <ScreenFade kind="loading">
        <StartupLoading testID="journey-loading" />
      </ScreenFade>
    );
  }

  const screen = journeyScreen(result, { setupError, planLinks: allowsExternalPurchaseLinks(), paidPlan });
  const onContactSupport = () => onOpenUrl(SUPPORT_URL);
  const menu = (
    <AccountMenu
      onContactSupport={onContactSupport}
      onSignOut={onSignOut}
      onDeleteAccount={canDeleteAccountFrom(result) ? onDeleteAccount : undefined}
    />
  );

  return (
    <ScreenFade kind={screen.kind}>
      {renderScreen(screen, { onRetry, onRefresh, onSignOut, onContactSupport, onOpenUrl, working, menu, onOpenPlans, endedPlan })}
    </ScreenFade>
  );
}

/**
 * Cross-fades from one screen to the next when the phase moves on. Keyed by
 * the kind of screen, so a poll that brings the same one back leaves it in
 * place. The first screen shows as it is: the launch has just faded it in.
 */
function ScreenFade({ kind, children }: { kind: JourneyScreen["kind"] | "loading"; children: ReactNode }) {
  return (
    <View style={styles.fadeArea}>
      <LayoutAnimationConfig skipEntering>
        <Animated.View
          key={kind}
          testID="journey-screen-fade"
          style={StyleSheet.absoluteFill}
          entering={journeyScreenEnter}
          exiting={journeyScreenExit}
        >
          {children}
        </Animated.View>
      </LayoutAnimationConfig>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Both screens are partly see-through halfway through a fade; the page
  // colour behind them keeps that from showing what is under the gate.
  fadeArea: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
    textAlign: "center",
  },
}));
