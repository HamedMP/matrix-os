"use client";

import { GuardianOnboardingLayer } from "@/components/onboarding/GuardianOnboardingLayer";
import { guardianBottomInsetPadding } from "@/components/onboarding/guardian-bottom-inset";

import { useEffect, useState, type ReactNode } from "react";
import { useAuth, RedirectToSignIn } from "@clerk/nextjs";
import { palette as c, fonts, lightFg } from "@matrix-os/brand";
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CircleDollarSignIcon,
  Loader2Icon,
  RefreshCwIcon,
  ServerIcon,
} from "@/lib/hugeicons";
import { useJourney, type JourneyState } from "@/hooks/useJourney";
import { MatrixBootMark } from "@/components/MatrixBootMark";
import { MatrixLoadingScreen } from "@/components/MatrixLoadingScreen";
import {
  PROVISIONING_RETRY_ERROR,
  freeProvisionFailureMessage,
  isAcceptedProvisionResponse,
  isAmbiguousProvisioningTimeout,
} from "@/lib/provisioning-handoff";
import { JOURNEY_STAGES, type JourneyStage } from "@matrix-os/contracts/lifecycle";
import { useStudioLifecycleEnabled } from "@/lib/billing";
import { StudioProvisioningSteps } from "./onboarding/StudioProvisioningSteps";
import { ComputerReady } from "@matrix-os/ui/billing";
import type { DeveloperToolId } from "@/components/onboarding/developer-tools";
import { Settings } from "@/components/Settings";
import { navigateForOnboarding } from "@/lib/onboarding-navigation";

// Phases where the shell (Desktop) takes over — first-run UI is owned by Desktop,
// ready is the running shell. BootSequence only renders the billing/build steps.
const PASSTHROUGH_PHASES = new Set<JourneyState["phase"]>(["first_run", "ready"]);
/**
 * How long an accepted build may leave the journey at install_choices_required
 * before the owner is offered a retry. Polling continues either way.
 */
const BUILD_STALL_MS = 120_000;
const APP_SESSION_POLL_MS = 4_000;

function isRetryableAppSessionStatus(status: number): boolean {
  return status === 402
    || status === 404
    || status === 408
    || status === 425
    || status === 429
    || status >= 500;
}

function isJourneyStage(stage: string): stage is JourneyStage {
  return (JOURNEY_STAGES as readonly string[]).includes(stage);
}

const STAGE_LABEL: Record<string, string> = {
  creating_server: "Creating your Matrix computer",
  booting: "Booting your computer",
  registering: "Connecting your computer",
  finalizing: "Finishing setup",
};

type BootStep = "account" | "billing" | "installs" | "computer";

const STEP_ORDER: BootStep[] = ["account", "billing", "installs", "computer"];
const STEP_LABEL: Record<BootStep, string> = {
  account: "Account",
  billing: "Billing",
  installs: "Installs",
  computer: "Computer",
};
const STEP_ICON: Record<BootStep, typeof CheckCircle2Icon> = {
  account: CheckCircle2Icon,
  billing: CircleDollarSignIcon,
  installs: CheckCircle2Icon,
  computer: ServerIcon,
};

function getStepState(step: BootStep, activeStep: BootStep): "done" | "active" | "pending" {
  const stepIndex = STEP_ORDER.indexOf(step);
  const activeIndex = STEP_ORDER.indexOf(activeStep);
  if (stepIndex < activeIndex) return "done";
  if (stepIndex === activeIndex) return "active";
  return "pending";
}

async function authHeaders(getToken: () => Promise<string | null>): Promise<HeadersInit> {
  const token = await getToken();
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function BootShell({
  children,
  activeStep = "account",
}: {
  children: ReactNode;
  activeStep?: BootStep;
}) {
  return (
    <main
      data-matrix-boot-sequence="true"
      style={{ paddingBottom: guardianBottomInsetPadding("2.5rem") }}
      className="flex min-h-screen flex-col items-center justify-center bg-page-bg px-6 py-10 text-center text-forest/80"
    >
      <section
        className="flex w-full max-w-5xl flex-col items-center gap-6 rounded-lg border border-forest/15 bg-white/85 p-6 shadow-[0_24px_80px_rgba(50,53,46,0.16)]"
        aria-live="polite"
      >
        <MatrixBootMark size={60} />
        <div className="flex w-full flex-wrap items-center justify-center gap-2 text-xs font-medium text-forest/70">
          {STEP_ORDER.map((step, index) => {
            const state = getStepState(step, activeStep);
            const Icon = STEP_ICON[step];
            return (
              <div key={step} className="flex min-w-0 items-center gap-2">
                {index > 0 ? <span className="hidden h-px w-5 bg-forest/15 sm:inline-block" aria-hidden="true" /> : null}
                <span
                  className={[
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1",
                    state === "active"
                      ? "border-ember/35 bg-ember/10 text-deep"
                      : state === "done"
                        ? "border-forest/15 bg-cream/60 text-forest"
                        : "border-forest/10 bg-white text-forest/50",
                  ].join(" ")}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{STEP_LABEL[step]}</span>
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-col items-center gap-4">{children}</div>
      </section>
    </main>
  );
}

function Spinner() {
  return <Loader2Icon className="size-5 animate-spin text-ember" aria-hidden="true" />;
}

/**
 * An accepted build the journey has not caught up with. It reads as the first
 * build stage; once stalled it offers a retry of the same request.
 */
function BuildRequested({
  stalled,
  working,
  onRetry,
}: {
  stalled: boolean;
  working: boolean;
  onRetry: () => void;
}) {
  if (!stalled) {
    return (
      <BootShell activeStep="computer">
        <Spinner />
        <h1 className="text-lg font-medium text-forest">Building your Matrix computer</h1>
        <p className="max-w-sm text-sm">{STAGE_LABEL.creating_server}</p>
      </BootShell>
    );
  }
  return (
    <BootShell activeStep="computer">
      <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
      <h1 className="text-lg font-medium text-forest">Setup is taking longer than expected</h1>
      <p role="alert" className="max-w-sm text-sm">
        Matrix has not started your computer yet. Try again, or contact support if this keeps happening.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          disabled={working}
          onClick={onRetry}
          className="inline-flex items-center gap-2 rounded-md text-sm font-medium hover:opacity-90 disabled:opacity-60"
          style={{ backgroundColor: c.deep, color: lightFg, padding: "0.5rem 1rem" }}
        >
          {working ? <Spinner /> : <RefreshCwIcon className="size-4" aria-hidden="true" />} Try again
        </button>
        <a href="mailto:support@matrix-os.com" className="text-sm underline">Contact support</a>
      </div>
    </BootShell>
  );
}

function AppSessionHandoff({
  completionRedirect,
  runtimeSlot,
  getToken,
}: {
  completionRedirect: string;
  runtimeSlot: string | null;
  getToken: () => Promise<string | null>;
}) {
  const [authenticationExpired, setAuthenticationExpired] = useState(false);
  const [handoffFailed, setHandoffFailed] = useState(false);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- this effect is the app-session readiness poller. It is gated by an authoritative ready journey phase, runs one request at a time, retries only after settlement, and cleans up its timer on unmount/redirect.
  useEffect(() => {
    let disposed = false;
    let retryTimer: number | undefined;

    function scheduleRetry(): void {
      if (disposed) return;
      retryTimer = window.setTimeout(() => {
        void exchangeSession();
      }, APP_SESSION_POLL_MS);
    }

    async function exchangeSession(): Promise<void> {
      try {
        const token = await getToken();
        if (disposed) return;
        if (!token) {
          setAuthenticationExpired(true);
          return;
        }
        const response = await fetch("/api/auth/app-session", {
          method: "POST",
          credentials: "include",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            redirectTo: completionRedirect,
            ...(runtimeSlot ? { runtime: runtimeSlot } : {}),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (disposed) return;
        if (response.ok) {
          navigateForOnboarding(completionRedirect);
          return;
        }
        if (response.status === 401 || response.status === 403) {
          setAuthenticationExpired(true);
          return;
        }
        // A 404 means the selected machine is not authorized for an app
        // session yet. Billing propagation and transient platform failures are
        // also passive states here: the journey already owns provisioning.
        if (isRetryableAppSessionStatus(response.status)) {
          scheduleRetry();
          return;
        }
        setHandoffFailed(true);
      } catch (error: unknown) {
        if (disposed) return;
        console.warn(
          "[boot] app-session handoff pending",
          error instanceof Error ? error.name : typeof error,
        );
        scheduleRetry();
      }
    }

    void exchangeSession();
    return () => {
      disposed = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [completionRedirect, getToken, runtimeSlot]);

  if (authenticationExpired) return <RedirectToSignIn />;

  if (handoffFailed) {
    return (
      <BootShell activeStep="computer">
        <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
        <h1 className="text-lg font-medium text-forest">Session needs a refresh</h1>
        <p role="alert" className="max-w-sm text-sm">
          Matrix couldn’t finish connecting this browser session.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-2 rounded-md border border-forest/20 px-3 py-1.5 text-sm hover:bg-forest/5"
        >
          Try again
        </button>
      </BootShell>
    );
  }

  return (
    <BootShell activeStep="computer">
      <Spinner />
      <h1 className="text-lg font-medium text-forest">Finishing your Matrix computer</h1>
      <p className="max-w-sm text-sm">
        Your computer is starting. Matrix will continue automatically when it is ready.
      </p>
    </BootShell>
  );
}

/**
 * Unified signup-to-ready boot sequence (spec 092 Phase C). Renders one
 * continuous flow driven by GET /api/journey: plan selection, payment settling,
 * machine build progress, and retry — then hands off to the shell once the
 * journey reaches first_run/ready. Replaces the billing wall + provisioning
 * poll. Callers may provide a validated device completion target; the sequence
 * preserves it through readiness and app-session exchange.
 */
export function BootSequence({
  children,
  platformSessionActive = false,
  e2eBypass = false,
  completionRedirect,
  runtimeSlot = null,
  passivePostCheckout = false,
  billingGateActive = false,
}: {
  children: ReactNode;
  platformSessionActive?: boolean;
  e2eBypass?: boolean;
  completionRedirect?: string;
  runtimeSlot?: string | null;
  passivePostCheckout?: boolean;
  billingGateActive?: boolean;
}) {
  // Server-verified session or e2e bypass: the journey is already past billing.
  if (platformSessionActive || e2eBypass) {
    return <>{children}</>;
  }
  return (
    <BootSequenceInner
      completionRedirect={completionRedirect}
      runtimeSlot={runtimeSlot}
      passivePostCheckout={passivePostCheckout}
      billingGateActive={billingGateActive}
    >
      {children}
    </BootSequenceInner>
  );
}

function BootSequenceInner({
  children,
  completionRedirect,
  runtimeSlot,
  passivePostCheckout,
  billingGateActive,
}: {
  children: ReactNode;
  completionRedirect?: string;
  runtimeSlot: string | null;
  passivePostCheckout: boolean;
  billingGateActive: boolean;
}) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  // A build the platform accepted (or may have accepted, after a timeout) that
  // the journey has not reflected yet. Its tools are kept for a retry; the
  // free plan names none.
  const [pendingBuild, setPendingBuild] = useState<{ developerTools?: DeveloperToolId[] } | null>(null);
  const [buildStalled, setBuildStalled] = useState(false);
  // Asked once per visit: a remounted install step must not ask again.
  const [acquisitionAnswered, setAcquisitionAnswered] = useState(false);
  const [sessionHandoffRequired, setSessionHandoffRequired] = useState(false);
  const { state, status, refreshJourney } = useJourney({
    enabled: isLoaded && isSignedIn,
    keepPolling: pendingBuild !== null || passivePostCheckout,
    runtimeSlot,
  });
  const [working, setWorking] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  // Studio v2 L4.4: the ready doors follow a build seen in this session only.
  const [sawBuild, setSawBuild] = useState(false);
  const [readyDoorsShown, setReadyDoorsShown] = useState(false);
  if (state?.phase === "provisioning" && !sawBuild) setSawBuild(true);
  const studioLifecycle = useStudioLifecycleEnabled();
  const readyDoorsDue = sawBuild && !readyDoorsShown && studioLifecycle;

  useEffect(() => {
    // BillingGate keeps this sequence mounted behind its billing UI. It already
    // owns plan selection there, so navigating again would reload checkout.
    if (billingGateActive || !isLoaded || !isSignedIn || status !== "ready" || state?.phase !== "plan_required") return;
    // The plans entrypoint opens BillingGate directly. Replace this entry so
    // Back cannot return to an extra step before billing.
    navigateForOnboarding(state.nextAction.url || "/?plans=1");
  }, [billingGateActive, isLoaded, isSignedIn, status, state?.phase, state?.nextAction.url]);

  useEffect(() => {
    if (!pendingBuild) return;
    if (state?.phase !== "install_choices_required") {
      // react-doctor-disable-next-line react-doctor/no-cascading-set-state, react-hooks-js/set-state-in-effect -- the authoritative journey has resolved the pending build request; this clears request state, it is not derivable during render.
      setPendingBuild(null);
      setBuildStalled(false);
      setWorking(false);
      return;
    }
    if (buildStalled) return;
    // The owner stays on the build screen and the journey keeps polling; after
    // this window they are also offered a retry. They are never sent back to
    // the install step, which would ask its questions again.
    const stallTimer = window.setTimeout(() => {
      setBuildStalled(true);
      setWorking(false);
    }, BUILD_STALL_MS);
    return () => {
      window.clearTimeout(stallTimer);
    };
  }, [pendingBuild, buildStalled, state?.phase]);

  /** The free plan names no tools: the platform preinstalls its fixed set. */
  async function startProvision(developerTools?: DeveloperToolId[]): Promise<void> {
    const freePlan = developerTools === undefined;
    setWorking(true);
    setInstallError(null);
    setBuildStalled(false);
    const finishProvision = (error: string | null = null): void => {
      setPendingBuild(null);
      setWorking(false);
      setInstallError(error);
    };
    try {
      const res = await fetch("/api/auth/provision-runtime", {
        method: "POST",
        credentials: "include",
        headers: await authHeaders(getToken),
        body: JSON.stringify({ developerTools }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 402) {
        finishProvision();
        refreshJourney();
        return;
      }
      if (!await isAcceptedProvisionResponse(res)) {
        finishProvision(freePlan ? await freeProvisionFailureMessage(res) : PROVISIONING_RETRY_ERROR);
        return;
      }
      // 202 means provisioning was accepted, not that a runtime is ready for
      // an app session. Reconcile through the journey until authorization.
      setSessionHandoffRequired(true);
      setPendingBuild({ developerTools });
      refreshJourney();
    } catch (err: unknown) {
      console.warn("[boot] provision start failed", err instanceof Error ? err.name : typeof err);
      if (isAmbiguousProvisioningTimeout(err)) {
        setSessionHandoffRequired(true);
        setPendingBuild({ developerTools });
        refreshJourney();
        return;
      }
      finishProvision(freePlan ? FREE_PLAN_COPY.setupRetry : PROVISIONING_RETRY_ERROR);
    }
  }

  async function retryProvision(): Promise<void> {
    setWorking(true);
    // react-doctor-disable-next-line react-doctor/async-defer-await -- the request must complete before clearing `working` and refreshing the journey; the await is the operation being awaited, not a deferrable guard.
    try {
      await fetch("/api/journey/retry-provision", {
        method: "POST",
        credentials: "include",
        headers: await authHeaders(getToken),
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err: unknown) {
      console.warn("[boot] retry-provision failed", err instanceof Error ? err.name : typeof err);
    }
    setWorking(false);
    refreshJourney();
  }

  if (!isLoaded) {
    return <MatrixLoadingScreen />;
  }

  // Signed-out / session-expired: the journey hook is disabled, so without this
  // branch the user would spin forever. Send them to the sign-in door.
  if (!isSignedIn) {
    return <RedirectToSignIn />;
  }

  if (status === "loading") {
    return <MatrixLoadingScreen />;
  }

  // Journey said the session is no longer valid — re-authenticate rather than
  // showing a dead retry loop.
  if (status === "unauthorized") {
    return <RedirectToSignIn />;
  }

  if (status === "unreachable") {
    return (
      <BootShell activeStep="account">
        <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
        <p className="text-sm">We can’t reach Matrix right now.</p>
        <button type="button" onClick={refreshJourney} className="inline-flex items-center gap-2 rounded-md border border-forest/20 px-3 py-1.5 text-sm hover:bg-forest/5">
          <RefreshCwIcon className="size-4" aria-hidden="true" /> Try again
        </button>
      </BootShell>
    );
  }

  if (
    state &&
    PASSTHROUGH_PHASES.has(state.phase) &&
    (completionRedirect || passivePostCheckout || sessionHandoffRequired)
  ) {
    return (
      <AppSessionHandoff
        completionRedirect={completionRedirect ?? "/"}
        runtimeSlot={runtimeSlot}
        getToken={getToken}
      />
    );
  }

  if (!state || PASSTHROUGH_PHASES.has(state.phase)) {
    // Studio v2 (spec 2792 LC-8, L4.4): right after a build this session, once
    // healthy, offer the three doors before the shell.
    if (state && readyDoorsDue && state.readiness?.status !== "degraded") {
      return (
        <BootShell activeStep="computer">
          <ComputerReady onDoor={(door) => {
            const url = new URL(window.location.href);
            url.searchParams.set("open", door);
            window.history.replaceState(window.history.state, "", url);
            setReadyDoorsShown(true);
          }} />
        </BootShell>
      );
    }
    // first_run/ready (or, defensively, no state): hand off to the shell, which
    // owns the first-run experience and the running desktop.
    return <>{children}</>;
  }

  const renderPhase = (): ReactNode => {
  switch (state.phase) {
    case "plan_required":
      return <MatrixLoadingScreen />;
    case "payment_settling":
      return (
        <BootShell activeStep="billing">
          {state.settling?.delayed ? (
            <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
          ) : (
            <Spinner />
          )}
          <h1 className="text-lg font-medium text-forest">
            {state.settling?.delayed ? "Taking longer than expected" : "Activating your subscription"}
          </h1>
          <p className="max-w-sm text-sm">{state.detail}</p>
          {state.settling?.delayed ? (
            <a href="mailto:support@matrix-os.com" className="text-sm underline">Contact support</a>
          ) : null}
        </BootShell>
      );
    case "install_choices_required":
      // The free plan takes no install choices (its preinstalls are fixed): the
      // journey asks for a direct start, which a device sign-in (passive path)
      // must still be able to make.
      if (pendingBuild) {
        return (
          <BuildRequested
            stalled={buildStalled}
            working={working}
            onRetry={() => void startProvision(pendingBuild.developerTools)}
          />
        );
      }
      if (passivePostCheckout && state.nextAction.kind === "start_provision") {
        return (
          <BootShell activeStep="computer">
            <h1 className="text-lg font-medium text-forest">Set up your Matrix computer</h1>
            <p className="max-w-sm text-sm">{state.detail}</p>
            {installError ? <p className="max-w-sm text-sm text-ember">{installError}</p> : null}
            <button
              type="button"
              disabled={working}
              onClick={() => void startProvision()}
              className="inline-flex items-center gap-2 rounded-md text-sm font-medium hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: c.deep, color: lightFg, padding: "0.5rem 1rem" }}
            >
              {working ? <Spinner /> : null} Set up
            </button>
          </BootShell>
        );
      }
      if (passivePostCheckout) {
        return (
          <BootShell activeStep="computer">
            <Spinner />
            <h1 className="text-lg font-medium text-forest">Finishing your Matrix computer</h1>
            <p className="max-w-sm text-sm">
              Your setup is already in progress. Matrix will continue automatically when it is ready.
            </p>
          </BootShell>
        );
      }
      return (
        <Settings
          open
          onOpenChange={() => {}}
          closeDisabled
          billingActiveOverride
          onboardingDefaultInstalls={{
            loading: working,
            error: installError,
            collectAcquisitionSource: !acquisitionAnswered,
            onAcquisitionSourceAnswered: () => setAcquisitionAnswered(true),
            freePlan: state.nextAction.kind === "start_provision",
            // The free plan's preinstalls are fixed server-side, so its request names no tools.
            onBuild: (tools) => {
              void startProvision(state.nextAction.kind === "start_provision" ? undefined : tools);
            },
          }}
        />
      );
    case "provisioning":
      return (
        <BootShell activeStep="computer">
          <Spinner />
          <h1 className="text-lg font-medium text-forest">Building your Matrix computer</h1>
          {studioLifecycle && state.progress && isJourneyStage(state.progress.stage) ? (
            <StudioProvisioningSteps stage={state.progress.stage} startedAt={state.progress.startedAt} />
          ) : (
            <p className="max-w-sm text-sm">
              {state.progress ? (STAGE_LABEL[state.progress.stage] ?? state.detail) : state.detail}
            </p>
          )}
        </BootShell>
      );
    case "provisioning_failed":
      return (
        <BootShell activeStep="computer">
          <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
          <h1 className="text-lg font-medium text-forest" style={{ fontFamily: fonts.display }}>Setup needs attention</h1>
          <p className="max-w-sm text-sm">{state.detail}</p>
          {state.failure?.retryable ? (
            <button
              type="button"
              disabled={working}
              onClick={() => void retryProvision()}
              className="inline-flex items-center gap-2 rounded-md text-sm font-medium hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: c.deep, color: lightFg, padding: "0.5rem 1rem" }}
            >
              {working ? <Spinner /> : <RefreshCwIcon className="size-4" aria-hidden="true" />} Retry setup
            </button>
          ) : (
            <a href="mailto:support@matrix-os.com" className="text-sm underline">Contact support</a>
          )}
        </BootShell>
      );
    case "account_required":
      return (
        <BootShell activeStep="account">
          <AlertCircleIcon className="size-6 text-ember" aria-hidden="true" />
          <h1 className="text-lg font-medium text-forest">Finishing account setup</h1>
          <p className="max-w-sm text-sm">{state.detail || "We are finishing your Matrix account setup."}</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button type="button" onClick={refreshJourney} className="inline-flex items-center gap-2 rounded-md border border-forest/20 px-3 py-1.5 text-sm hover:bg-forest/5">
              <RefreshCwIcon className="size-4" aria-hidden="true" /> Try again
            </button>
            <a href="mailto:support@matrix-os.com" className="text-sm underline">Contact support</a>
          </div>
        </BootShell>
      );
    default:
      // Unknown phase: do NOT fall through to the shell. Show a safe wait state.
      return (
        <BootShell activeStep="account">
          <Spinner />
          <p className="text-sm">Checking setup status…</p>
        </BootShell>
      );
  }
  };
  return <>
    {renderPhase()}
    <GuardianOnboardingLayer state={state} onResolved={refreshJourney} />
  </>;
}
