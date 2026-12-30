import "@/lib/hermes-polyfills";
import { useLocalSearchParams, useNavigationContainerRef, useRouter } from "expo-router";
import { getClerkInstance, useAuth } from "@clerk/clerk-expo";
import { useEffect, useRef, useState } from "react";
import {
  HOSTED_GATEWAY_URL,
  getMobileJourneyGatewayUrl,
  getMobileJourneyRuntimeSlot,
  getSelectedGatewayConnection,
  isHostedGatewayUrl,
} from "@/lib/storage";
import { JourneyWithPlans } from "@/components/purchase/JourneyWithPlans";
import { useAppStoreSession } from "@/lib/app-store/session";
import { StartupLoading } from "@/components/StartupScreen";
import { SignInScreen } from "@/components/auth/SignInScreen";
import { PROVISION_START_MESSAGES, fetchMobileJourney, isConnectablePhase, requestMobileProvisionStart, type JourneyFetchResult } from "@/lib/journey";
import { forgetJourneyConnectable, rememberJourneyConnectable, wasJourneyConnectable } from "@/lib/journey-cache";
import { showGateFromRoot } from "@/lib/root-navigation";
import { clearAllScrollback } from "@/lib/terminal-scrollback";
import { signOutWithNotifications } from "@/lib/notifications/sign-out";
import { resetAnalytics } from "@/lib/analytics";
import { openLink } from "@/lib/open-link";
import { mobileQueryClient } from "@/lib/query-client";
import { mobileQueryKeys } from "@/lib/requests";
import { withTimeLimit } from "@/lib/time-limit";

// Re-poll cadence while the machine is building / payment is settling, so the
// user isn't stranded on a static spinner waiting for a phase transition.
const JOURNEY_POLL_INTERVAL_MS = 5_000;
// Clerk's getToken has no limit of its own; the requests after it do.
const SESSION_TOKEN_LIMIT_MS = 10_000;

/**
 * The computers were read when the app opened. Without a second read, one that
 * was set up since then stays unknown to Chat, which cannot send without it.
 */
function askForNewComputer(userId: string) {
  const queryKey = mobileQueryKeys.activeComputer(userId);
  if (mobileQueryClient.getQueryData(queryKey) === null) void mobileQueryClient.invalidateQueries({ queryKey });
}

// Signed-in users are routed through the journey gate: only a connectable phase
// (first_run/ready) enters the drawer shell; otherwise the user sees their
// onboarding phase (plan / settling / building / retry) instead of a broken shell.
function SignedInJourneyGate() {
  const router = useRouter();
  // An answer that sends the user back here can arrive after the shell has
  // replaced this screen, so the way back goes through the root stack.
  const navigation = useNavigationContainerRef();
  // Billing's See plans (7.3b) asks for 6.1 itself rather than the gate's screen.
  const { plans } = useLocalSearchParams<{ plans?: string }>();
  const { getToken, signOut, userId } = useAuth();
  const [result, setResult] = useState<JourneyFetchResult | null>(null);
  const [working, setWorking] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  // @clerk/clerk-expo's useAuth wraps getToken in a new function on every
  // render. As a dependency of the check below it re-ran the check after every
  // answer, asking the platform several times a second.
  const getTokenRef = useRef(getToken);
  useEffect(() => { getTokenRef.current = getToken; }, [getToken]);
  // One session for the whole gate: billing status, purchases and Restore.
  const appStoreSession = useAppStoreSession();
  // A build start's outcome waits here for the journey's next answer, so the
  // screen and its busy button stay put until both change together.
  const pendingStartRef = useRef<{ setupError: string | null } | null>(null);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (next: JourneyFetchResult) => {
      const pending = pendingStartRef.current;
      pendingStartRef.current = null;
      if (pending) {
        setSetupError(pending.setupError);
        setWorking(false);
      }
      setResult(next);
    };
    void (async () => {
      // True once this launch has opened the shell on a remembered answer; the
      // request below then only confirms it instead of holding the app back.
      let enteredFromMemory = false;
      try {
        const [gateway, remembered] = await Promise.all([
          getSelectedGatewayConnection(),
          userId ? wasJourneyConnectable(userId) : false,
        ]);
        if (!isHostedGatewayUrl(gateway.url)) {
          router.replace("/(drawer)" as any);
          return;
        }
        if (remembered && active) {
          enteredFromMemory = true;
          router.replace("/(drawer)" as any);
        }
        const token = await withTimeLimit(getTokenRef.current(), SESSION_TOKEN_LIMIT_MS);
        // Asked about the selected computer: an account's other computers can
        // be down while this one runs.
        const next = await fetchMobileJourney(
          getMobileJourneyGatewayUrl(gateway.url),
          token,
          getMobileJourneyRuntimeSlot(gateway.url),
        );
        // With a remembered answer the shell has been open while this was in
        // flight, so by now another account may be signed in.
        const stillSignedIn = () => !enteredFromMemory || getClerkInstance().user?.id === userId;
        if (next.status === "ok" && isConnectablePhase(next.journey.phase)) {
          if (userId && stillSignedIn()) {
            void rememberJourneyConnectable(userId);
            askForNewComputer(userId);
          }
          if (active && !enteredFromMemory) router.replace("/(drawer)" as any);
          return;
        }
        if (enteredFromMemory) {
          // Only a definite answer brings the user back to this gate. A check
          // that could not be made leaves them in the shell, which reports its
          // own connection errors.
          if (next.status === "unreachable" || next.status === "unrecognized") return;
          // The answer is about this user's account, so their remembered
          // answer goes whoever is signed in now.
          await forgetJourneyConnectable(userId);
          const selected = await getSelectedGatewayConnection();
          // Nothing is awaited between this check and the redirect: the
          // session on screen is not sent to the gate by an answer about a
          // different account or computer.
          if (selected.url !== gateway.url || !stillSignedIn()) return;
          showGateFromRoot(navigation);
          return;
        }
        if (!active) return;
        show(next);
        // Auto-poll transitional phases so the spinner actually progresses and
        // hands off to the shell once ready; terminal phases wait on the user.
        if (next.status === "ok" && (next.journey.phase === "provisioning" || next.journey.phase === "payment_settling")) {
          timer = setTimeout(() => { if (active) setNonce((n) => n + 1); }, JOURNEY_POLL_INTERVAL_MS);
        }
      } catch (err: unknown) {
        // getToken() (Clerk token refresh) can reject or run out of time; don't
        // strand the user on a permanent spinner — surface a retryable unreachable state instead.
        console.warn("[mobile] journey load failed", err instanceof Error ? err.name : typeof err);
        if (active && !enteredFromMemory) show({ status: "unreachable" });
      }
    })();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [router, navigation, nonce, userId]);

  function reload() {
    setResult(null);
    setNonce((n) => n + 1);
  }

  async function handleSignOut() {
    // Clearing the Clerk session flips isSignedIn → false, so Index re-renders
    // the landing screen where the user can sign in again.
    clearAllScrollback();
    resetAnalytics();
    try {
      await signOutWithNotifications({ ownerId: userId, getToken, signOut });
    } catch (err: unknown) {
      console.warn("[mobile] sign-out failed", err instanceof Error ? err.name : typeof err);
    }
  }

  async function handleRetry() {
    setWorking(true);
    let refusal: string | null;
    try {
      // A refused start says why; the journey's next answer shows the real state.
      // The start is for the computer whose state the gate shows.
      const gateway = await getSelectedGatewayConnection();
      const token = await withTimeLimit(getToken(), SESSION_TOKEN_LIMIT_MS);
      refusal = await requestMobileProvisionStart(HOSTED_GATEWAY_URL, token, getMobileJourneyRuntimeSlot(gateway.url));
    } catch (err: unknown) {
      // getToken() (Clerk token refresh) can reject or run out of time.
      console.warn("[mobile] retry-provision failed", err instanceof Error ? err.name : typeof err);
      refusal = PROVISION_START_MESSAGES.unreachable;
    }
    // The current screen stays up, its button busy, until that answer comes;
    // clearing it first flashed the set-up and loading screens in between.
    pendingStartRef.current = { setupError: refusal };
    setNonce((n) => n + 1);
  }

  // An account can exist without ever getting past this gate (no plan, a failed
  // build), and deletion has to be reachable from inside the app for every
  // account (App Store Guideline 5.1.1(v)): the gate's ··· menu offers it once
  // the account is known. The account API needs no computer.
  return (
    <JourneyWithPlans
      session={appStoreSession}
      result={result}
      working={working}
      setupError={setupError}
      onRetry={handleRetry}
      onRefresh={reload}
      onSignOut={handleSignOut}
      onDeleteAccount={() => router.push("/settings-detail/delete-account" as any)}
      onOpenUrl={(url) => void openLink(url)}
      openPlansOnArrival={plans === "open"}
    />
  );
}

export default function Index() {
  const { isSignedIn } = useAuth();
  const router = useRouter();
  const [checkingSelfHosted, setCheckingSelfHosted] = useState(true);

  useEffect(() => {
    if (isSignedIn) {
      return;
    }
    let cancelled = false;
    getSelectedGatewayConnection()
      .then((gateway) => {
        if (cancelled) return;
        if (!isHostedGatewayUrl(gateway.url) && gateway.token) {
          router.replace("/(drawer)" as any);
          return;
        }
        setCheckingSelfHosted(false);
      })
      .catch(() => {
        if (!cancelled) setCheckingSelfHosted(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isSignedIn, router]);

  if (isSignedIn) {
    return <SignedInJourneyGate />;
  }

  // The same startup screen as every other wait at launch.
  if (checkingSelfHosted) return <StartupLoading />;

  return <SignInScreen />;
}
