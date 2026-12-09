import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { StartupLoading } from "@/components/StartupScreen";
import {
  PROVISIONING_STAGE_LABEL,
  type JourneyFetchResult,
  type MobileJourneyState,
} from "@/lib/journey";
import { allowsExternalPurchaseLinks } from "@/lib/store-policy";

import { HOSTED_GATEWAY_URL } from "@/lib/hosted-origin";

const SUPPORT_URL = "mailto:support@matrix-os.com";

interface JourneyGateProps {
  /** null while the first fetch is in flight. */
  result: JourneyFetchResult | null;
  onRetry: () => void;
  onOpenUrl: (url: string) => void;
  /** Re-fetch the journey (no side effects) — used as a manual poll fallback. */
  onRefresh?: () => void;
  /** Clear the local Clerk session so the user can sign in again. */
  onSignOut?: () => void;
  working?: boolean;
  /** Fixed copy explaining why the last build start was refused; never server text. */
  setupError?: string | null;
}

function Centered({ children, scrollable = false }: { children: React.ReactNode; scrollable?: boolean }) {
  if (scrollable) {
    return (
      <ScrollView style={styles.scrollContainer} contentContainerStyle={styles.scrollContent} testID="journey-gate">
        <View style={styles.card}>{children}</View>
      </ScrollView>
    );
  }
  return (
    <View style={styles.container} testID="journey-gate">
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Title({ children }: { children: React.ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

function Body({ children }: { children: React.ReactNode }) {
  return <Text style={styles.body}>{children}</Text>;
}

function PrimaryButton({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
    >
      <Text style={styles.buttonLabel}>{label}</Text>
    </Pressable>
  );
}

interface PlanRequiredProps {
  ownHostSetup?: true;
  detail: string;
  plansUrl?: string;
  onOpenUrl: (url: string) => void;
  onRefresh: () => void;
  onSignOut: () => void;
}

function PlanRequired({ detail, plansUrl, ownHostSetup, onOpenUrl, onRefresh, onSignOut }: PlanRequiredProps) {
  const hostSetup = ownHostSetup && <PrimaryButton label="Use your own computer" testID="journey-own-host"
    onPress={() => onOpenUrl(`${HOSTED_GATEWAY_URL}/connect?host=1`)} />;
  if (!allowsExternalPurchaseLinks()) {
    // Store builds: local, neutral copy only. The server detail and plans URL
    // point at purchasing outside the app, so neither is shown here.
    return (
      <Centered scrollable>
        <Title>{ownHostSetup ? "Set up your workspace" : "No active plan"}</Title>
        {hostSetup}
        <Body>{ownHostSetup ? "Run Matrix for free on a computer you own." : "This account doesn’t have an active Matrix computer plan. If you expected access, check again or sign in with another account."}</Body>
        <PrimaryButton label="Check again" testID="journey-refresh" onPress={onRefresh} />
        <PrimaryButton label="Sign out" testID="journey-sign-out" onPress={onSignOut} />
        <PrimaryButton label="Contact support" testID="journey-support" onPress={() => onOpenUrl(SUPPORT_URL)} />
      </Centered>
    );
  }
  return (
    <Centered>
      <Title>{ownHostSetup ? "Set up your workspace" : "Choose your plan"}</Title>
      {hostSetup}
      <Body>{detail}</Body>
      {plansUrl ? (
        <PrimaryButton label="View plans" testID="journey-open-plans" onPress={() => onOpenUrl(plansUrl)} />
      ) : null}
      {/* Always offer a way forward — the user picks a plan elsewhere (web),
          then taps to re-check, even when the server omits a URL. */}
      <PrimaryButton label="Check again" testID="journey-refresh" onPress={onRefresh} />
    </Centered>
  );
}

/**
 * Renders the user's onboarding phase on mobile (spec 092). Phase-appropriate
 * screens for plan selection, payment settling, machine build, and retry —
 * `first_run`/`ready` are handled by the caller (it hands off to the shell).
 */
export function JourneyGate({ result, onRetry, onOpenUrl, onRefresh = () => {}, onSignOut = () => {}, working = false, setupError = null }: JourneyGateProps) {
  const { theme } = useUnistyles();
  // The first answer is still on its way: hold the startup screen rather than
  // switching to a loading layout of its own for a moment.
  if (!result) return <StartupLoading testID="journey-loading" />;

  if (result.status === "unauthorized") {
    return (
      <Centered>
        <Title>Please sign in again</Title>
        <Body>Your session expired.</Body>
        <PrimaryButton label="Sign in again" testID="journey-sign-in" onPress={onSignOut} />
      </Centered>
    );
  }

  if (result.status === "unreachable") {
    return (
      <Centered>
        <Title>Can’t reach Matrix</Title>
        <Body>We couldn’t reach Matrix right now.</Body>
        <PrimaryButton label="Try again" onPress={onRetry} testID="journey-retry" />
      </Centered>
    );
  }

  const journey = result.journey;
  switch (journey.phase) {
    case "account_required":
      // The local Clerk session no longer resolves to a platform account; the
      // only way forward is to re-authenticate, not to wait on a spinner.
      return (
        <Centered>
          <Title>Please sign in again</Title>
          <Body>{journey.detail || "Your session needs to be refreshed to continue."}</Body>
          <PrimaryButton label="Sign in again" testID="journey-sign-in" onPress={onSignOut} />
        </Centered>
      );
    case "plan_required":
      return <PlanRequired ownHostSetup={journey.ownHostSetup} detail={journey.detail} plansUrl={journey.nextAction.url} onOpenUrl={onOpenUrl} onRefresh={onRefresh} onSignOut={onSignOut} />;
    case "payment_settling":
      return (
        <Centered>
          {journey.settling?.delayed ? null : <ActivityIndicator color={theme.v2.colors.textSubtle} testID="journey-loading" />}
          <Title>{journey.settling?.delayed ? "Taking longer than expected" : "Activating your subscription"}</Title>
          <Body>{journey.detail}</Body>
          {journey.settling?.delayed ? (
            <PrimaryButton label="Contact support" testID="journey-support" onPress={() => onOpenUrl(SUPPORT_URL)} />
          ) : null}
        </Centered>
      );
    case "install_choices_required":
      return <InstallChoices journey={journey} working={working} error={setupError} onStart={onRetry} />;
    case "provisioning":
      return (
        <Centered>
          <ActivityIndicator color={theme.v2.colors.textSubtle} testID="journey-loading" />
          <Title>Building your Matrix computer</Title>
          <Body>{journey.progress ? (PROVISIONING_STAGE_LABEL[journey.progress.stage] ?? journey.detail) : journey.detail}</Body>
        </Centered>
      );
    case "provisioning_failed":
      return (
        <Centered>
          <Title>Setup needs attention</Title>
          <Body>{journey.detail}</Body>
          {setupError ? <SetupError message={setupError} /> : null}
          {journey.failure?.retryable ? (
            <PrimaryButton label={working ? "Retrying…" : "Retry setup"} testID="journey-retry" onPress={onRetry} />
          ) : (
            <>
              <PrimaryButton label="Contact support" testID="journey-support" onPress={() => onOpenUrl(SUPPORT_URL)} />
              <PrimaryButton label="Check again" testID="journey-refresh" onPress={onRefresh} />
            </>
          )}
        </Centered>
      );
    default:
      // first_run / ready — the caller redirects.
      return <HandOff />;
  }
}

/** The platform offers a direct start (free plan): no plans and no install choices. */
function InstallChoices({ journey, working, error, onStart }: {
  journey: MobileJourneyState; working: boolean; error: string | null; onStart: () => void;
}) {
  if (journey.nextAction.kind !== "start_provision") return <HandOff />;
  const idleLabel = error ? "Try again" : "Set up";
  return (
    <Centered>
      <Title>Set up your Matrix computer</Title>
      <Body>{journey.detail}</Body>
      {/* Same copy as the web install step (spec 2691): fixed preinstalls and the sleep rule. */}
      <Body>{FREE_PLAN_COPY.preinstalls}</Body>
      <Body>{FREE_PLAN_COPY.sleep}</Body>
      {error ? <SetupError message={error} /> : null}
      <PrimaryButton label={working ? "Starting…" : idleLabel} testID="journey-start" onPress={onStart} />
    </Centered>
  );
}

function SetupError({ message }: { message: string }) {
  return <Text accessibilityRole="alert" testID="journey-setup-error" style={styles.error}>{message}</Text>;
}

function HandOff() {
  const { theme } = useUnistyles();
  return (
    <Centered>
      <ActivityIndicator color={theme.v2.colors.textSubtle} testID="journey-loading" />
      <Body>Opening your Matrix computer…</Body>
    </Centered>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.background, padding: theme.spacing.lg },
  scrollContainer: { flex: 1, backgroundColor: theme.colors.background },
  scrollContent: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: theme.spacing.lg },
  card: { alignItems: "center", gap: theme.spacing.md, maxWidth: 360 },
  title: { fontFamily: theme.fonts.sansSemiBold, fontSize: 20, color: theme.v2.colors.textDefault, textAlign: "center" },
  body: { fontFamily: theme.fonts.sans, fontSize: 14, color: theme.v2.colors.textDefault, opacity: 0.8, textAlign: "center" },
  button: { backgroundColor: theme.v2.colors.controlPrimary, paddingVertical: theme.spacing.sm, paddingHorizontal: theme.spacing.lg, borderRadius: theme.radius.md },
  buttonPressed: { opacity: 0.85 },
  error: { fontFamily: theme.fonts.sans, fontSize: 14, color: theme.v2.colors.danger, textAlign: "center" },
  buttonLabel: { fontFamily: theme.fonts.sansSemiBold, fontSize: 15, color: theme.v2.colors.onControlPrimary },
}));
