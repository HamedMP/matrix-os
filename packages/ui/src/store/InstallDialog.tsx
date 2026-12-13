import { useEffect, useRef, useState, useMemo, type ReactNode } from "react";
import {
  STORE_CONNECT_FAILURE_COPY,
  storeErrorCopy,
  type StoreConnectFailure,
  type StoreConnection,
  type StoreInstallJob,
  type StoreInstallPlan,
  type StoreInstallSource,
  type StoreListingView,
  type StoreWorksWith,
} from "@matrix-os/contracts/store";
import { Dialog } from "../Dialog.js";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort } from "./store-port.js";
import { OrgApprovalRequest } from "./OrgApprovalRequest.js";
import { JOB_POLL_MAX_FAILURES, humanizeAction, installSteps, isPermanentJobError, isServiceConnected, isTerminal, jobPollDelay, joinNames, progressLines, restoreAccessCopy, reviewedSkips, settleLostJob, skippedServices, type InstallStep } from "./install-model.js";
import { Button } from "../Button.js";

const JOB_POLL_MS = 400;
/** Consecutive failed status checks, and whether the dialog stopped asking after too many. */
const POLL_HEALTHY: { failures: number; stalled: boolean } = { failures: 0, stalled: false };

export interface InstallDialogProps {
  listing: StoreListingView;
  /** Where in the Store the owner pressed Get (reported for the publisher's "where installs came from"). */
  source?: StoreInstallSource;
  client: StoreClient;
  port: Pick<StorePort, "connect" | "iconUrl" | "updateSystem">;
  inventory: StoreConnection[] | null | undefined;
  refreshInventory(): void;
  onInstalled(job: StoreInstallJob): void;
  onOpen(path: string, name: string): void;
  /** `pendingJobId` names an install still running when the dialog is hidden, so the page can keep following it. */
  /** `last` is the newest status the dialog read for that job, so a follower can settle it if the gateway loses it. */
  onClose(pendingJobId?: string | null, last?: StoreInstallJob | null): void;
  /** A job that started after the dialog was closed (the start request was still pending). */
  onBackgroundJob?(jobId: string, last?: StoreInstallJob | null): void;
}

type ConnectState = { service: string; status: "connecting" } | { service: string; status: "failed"; reason: StoreConnectFailure } | null;

function codeOf(error: unknown): string {
  return error instanceof StoreRequestError ? error.code : "unknown";
}

function Stepper({ steps, current }: { steps: InstallStep[]; current: InstallStep }) {
  const labels: Record<InstallStep, string> = { integrations: "Integrations", permissions: "Permissions", progress: "Install" };
  const index = steps.indexOf(current);
  return (
    <ol className="mxst-stepper" aria-label="Install steps">
      {steps.map((step, i) => (
        <li key={step} data-state={i < index ? "done" : i === index ? "current" : "todo"} aria-current={i === index ? "step" : undefined}>
          <span className="mxst-stepper__dot" aria-hidden="true">{i < index ? "✓" : i + 1}</span>{labels[step]}
        </li>
      ))}
    </ol>
  );
}

/** Unknown connections: every service would be sent as skipped, so installing waits for the inventory or an explicit choice. */
type InventoryGate = "ready" | "loading" | "failed";

function InventoryNotice({ gate, onRetry }: { gate: InventoryGate; onRetry(): void }) {
  if (gate === "loading") return <p className="mxst-muted" aria-busy="true">Checking which integrations are connected…</p>;
  if (gate === "failed") {
    return (
      <div className="mxst-banner" role="alert">
        <p>Couldn't check which integrations are connected.</p>
        <Button variant="secondary" size="sm" onClick={onRetry}>Check again</Button>
      </div>
    );
  }
  return null;
}

function IntegrationsStep({ plan, inventory, gate, connect, onConnect, onRetryInventory, onSkip, onContinue }: {
  plan: StoreInstallPlan; inventory: InstallDialogProps["inventory"]; gate: InventoryGate; connect: ConnectState;
  onConnect(service: string): void; onRetryInventory(): void; onSkip(): void; onContinue(): void;
}) {
  const connected = plan.integrations.filter(s => isServiceConnected(s.id, inventory));
  const missing = skippedServices(plan.integrations, inventory);
  return (
    <section aria-labelledby="mxst-install-integrations">
      {/* Figma 79.5: "2 of 3 integrations connected." (the count only when the inventory is known). */}
      <h3 id="mxst-install-integrations" className="mxst-dialog__heading">
        {inventory
          ? `${connected.length} of ${plan.integrations.length} integration${plan.integrations.length === 1 ? "" : "s"} connected.`
          : `It works with ${plan.integrations.length} integration${plan.integrations.length === 1 ? "" : "s"}.`}
      </h3>
      <ul className="mxst-install-list">
        {plan.integrations.map(service => {
          const accounts = (inventory ?? []).filter(c => c.service === service.id && c.status === "active");
          const state = inventory === null || inventory === undefined ? "unknown" : accounts.length > 0 ? "connected" : service.optional ? "optional" : "needs_connecting";
          const failed = connect?.service === service.id && connect.status === "failed" ? connect.reason : null;
          return (
            <li key={service.id} className="mxst-install-row" data-failed={failed ? "" : undefined}>
              <div className="mxst-install-row__main">
                <StoreIntegrationChip service={service} state={failed ? "failed" : state} />
                {failed ? <p className="mxst-install-row__error" role="alert">{service.name} didn't connect. {STORE_CONNECT_FAILURE_COPY[failed]}</p> : null}
              </div>
              {state !== "connected" ? (
                <Button variant="secondary" size="sm" disabled={connect?.status === "connecting"} aria-busy={connect?.service === service.id && connect.status === "connecting"}
                  aria-label={failed || (connect?.service === service.id && connect.status === "connecting") ? undefined : `Connect ${service.name}`} onClick={() => onConnect(service.id)}>
                  {connect?.service === service.id && connect.status === "connecting" ? "Waiting for sign-in…" : failed ? "Try again" : "Connect"}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <InventoryNotice gate={gate} onRetry={onRetryInventory} />
      {missing.length > 0 && gate === "ready" ? <p className="mxst-muted">Without {joinNames(missing.map(s => s.name))}, the app is installed with limited access. {restoreAccessCopy(missing.map(s => s.name))}</p> : null}
      <p className="mxst-muted mxst-dialog__foot-note">Uses Matrix integrations. Revoke any time in Settings › Integrations.</p>
      <div className="mxst-dialog__actions">
        {missing.length > 0 && gate !== "loading" ? <Button variant="ghost" size="sm" onClick={onSkip}>Install without {joinNames(missing.map(s => s.name))}</Button> : null}
        <Button variant="primary" size="sm" disabled={gate !== "ready" || (missing.length > 0 && connect?.status === "connecting")} onClick={onContinue}>Continue</Button>
      </div>
    </section>
  );
}

function PermissionsStep({ plan, skipped, gate, onRetryInventory, onInstall, onBack, busy }: {
  /** The services this install leaves out: the same list the install request sends. */
  plan: StoreInstallPlan; skipped: StoreWorksWith[]; gate: InventoryGate; onRetryInventory(): void; onInstall(): void;
  /** Back to Integrations (79.6); absent when the app has no integrations step. */
  onBack?(): void; busy: boolean;
}) {
  return (
    <section aria-labelledby="mxst-install-permissions">
      <h3 id="mxst-install-permissions" className="mxst-dialog__heading">Allow {plan.name} to…</h3>
      <p className="mxst-muted">Review before it installs</p>
      {/* R-IN-5: never "no permissions" while the app has some. */}
      {plan.permissions.length === 0 ? <p className="mxst-muted">This app uses only its own tables.</p> : (
        <ul className="mxst-install-list">
          {plan.permissions.map(permission => (
            <li key={permission.service} className="mxst-permission">
              <strong>{permission.serviceName}</strong>
              <span className="mxst-muted">{permission.actions.map(humanizeAction).join(" · ")}</span>
            </li>
          ))}
        </ul>
      )}
      {skipped.map(service => (
        <p key={service.id} className="mxst-banner" role="note">{service.name} isn't connected, so {plan.name} is installed without it.</p>
      ))}
      {skipped.length > 0 ? <p className="mxst-muted">Connecting later doesn't give {plan.name} access. {restoreAccessCopy(skipped.map(s => s.name))}</p> : null}
      <InventoryNotice gate={gate} onRetry={onRetryInventory} />
      <p className="mxst-muted">Runs on {plan.computer.name}, in the sandboxed app runtime. Its data lives in your Matrix database.</p>
      <div className="mxst-dialog__actions">
        {onBack ? <Button variant="ghost" size="sm" disabled={busy} onClick={onBack}>Back</Button> : null}
        <Button variant="primary" size="sm" disabled={busy || gate !== "ready"} onClick={onInstall}>{plan.alreadyInstalled ? "Reinstall" : "Allow and install"}</Button>
      </div>
    </section>
  );
}

function limitedNames(plan: StoreInstallPlan, job: StoreInstallJob): string[] {
  const limited = new Set(job.limitedBy);
  return plan.integrations.filter(s => limited.has(s.id)).map(s => s.name);
}

/** Fixed copy per failure code; never the server's text. */
const FAILURE_DETAIL: Partial<Record<NonNullable<StoreInstallJob["errorCode"]>, string>> = {
  changed: ". A new version came out while it was installing; try again to review it.",
  conflict: ". Another app on this computer already uses this name, or still has data saved under it.",
  // Nothing was installed; an immediate retry would be paused again, so only Done is offered.
  paused: ". The Matrix Store is paused right now. Try again later.",
};

/** Figma 79.7/79.8: a short heading, then the computer (and version) on its own line. */
function ProgressHeading({ plan, job }: { plan: StoreInstallPlan; job: StoreInstallJob }) {
  if (job.state === "installed") {
    return (
      <>
        <h3 id="mxst-install-progress" className="mxst-dialog__heading mxst-settle">{plan.name} is installed</h3>
        <p className="mxst-muted">On {plan.computer.name} · version {job.version}</p>
      </>
    );
  }
  if (job.state === "failed") return <h3 id="mxst-install-progress" className="mxst-dialog__heading">{plan.name} didn't install · Nothing was changed on {plan.computer.name}{(job.errorCode && FAILURE_DETAIL[job.errorCode]) ?? ""}</h3>;
  return (
    <>
      <h3 id="mxst-install-progress" className="mxst-dialog__heading">Installing {plan.name}</h3>
      <p className="mxst-muted">On {plan.computer.name}</p>
    </>
  );
}

/** The progress footer: Open when done, Try again on a failure that can succeed, Done when paused. */
function ProgressActions({ plan, job, stalled, onHide, onRetry, onCheckAgain, onOpen }: {
  plan: StoreInstallPlan; job: StoreInstallJob; stalled: boolean; onHide(): void; onRetry(): void; onCheckAgain(): void; onOpen(): void;
}) {
  if (job.state === "installed") return <><Button variant="ghost" size="sm" onClick={onHide}>Done</Button><Button variant="primary" size="sm" onClick={onOpen}>Open {plan.name}</Button></>;
  if (job.state === "failed" && job.errorCode === "paused") return <Button variant="ghost" size="sm" onClick={onHide}>Done</Button>;
  if (job.state === "failed") return <Button variant="primary" size="sm" onClick={onRetry}>Try again</Button>;
  if (stalled) return <><Button variant="ghost" size="sm" onClick={onHide}>Hide</Button><Button variant="primary" size="sm" onClick={onCheckAgain}>Check again</Button></>;
  return <><span className="mxst-muted">You can close this. It keeps installing.</span><Button variant="ghost" size="sm" onClick={onHide}>Hide</Button></>;
}

function ProgressStep({ plan, job, stalled, onHide, onRetry, onCheckAgain, onOpen }: {
  /** `stalled`: the status could not be read after several tries, so the dialog stopped asking. */
  plan: StoreInstallPlan; job: StoreInstallJob; stalled: boolean; onHide(): void; onRetry(): void; onCheckAgain(): void; onOpen(): void;
}) {
  const lines = progressLines(job, plan.integrations);
  const done = job.state === "installed";
  const failed = job.state === "failed";
  return (
    <section aria-labelledby="mxst-install-progress" aria-live="polite">
      <ProgressHeading plan={plan} job={job} />
      {!done ? <div className="mxst-progress" role="progressbar" aria-valuemin={0} aria-valuemax={lines.length} aria-valuenow={job.stepsDone}><span style={{ width: `${(job.stepsDone / lines.length) * 100}%` }} /></div> : null}
      <ol className="mxst-progress-lines">
        {lines.map((line, i) => {
          const stopped = failed && job.failedStep === i;
          return <li key={line} data-state={i < job.stepsDone ? "done" : stopped ? "failed" : "todo"}>{line}{stopped ? " · didn't finish" : ""}</li>;
        })}
      </ol>
      {done && job.limitedBy.length > 0 ? (
        <p className="mxst-banner" role="note">Installed without {joinNames(limitedNames(plan, job))}, so {plan.name} stays limited. {restoreAccessCopy(limitedNames(plan, job))}</p>
      ) : null}
      {stalled && !done && !failed ? <p className="mxst-banner" role="alert">Can't check on this install right now. It may still be running.</p> : null}
      <div className="mxst-dialog__actions">
        <ProgressActions plan={plan} job={job} stalled={stalled} onHide={onHide} onRetry={onRetry} onCheckAgain={onCheckAgain} onOpen={onOpen} />
      </div>
    </section>
  );
}

/**
 * What the dialog shows instead of the install steps: a plan that failed, an org policy that couldn't
 * be read, an org approval to ask for, or a release this computer is too old for. `null` otherwise.
 */
function planBlocker({ client, appName, planError, plan, onRetryPlan, onUpdateSystem }: {
  client: StoreClient; appName: string; planError: string | null; plan: StoreInstallPlan | null; onRetryPlan(): void; onUpdateSystem?(): void;
}): ReactNode {
  if (planError === "conflict") {
    // The release or its access changed after the Store read it (Codex r9/r10 P2-2), or the plan
    // expired while the dialog was open (r11 P3-1): a new plan shows what it asks for now.
    return (
      <div className="mxst-error" role="alert">
        <p>{appName} needs a fresh check before it installs. Check again to see what it asks for now.</p>
        <Button variant="secondary" size="sm" onClick={onRetryPlan}>Check again</Button>
      </div>
    );
  }
  if (planError) {
    return (
      <div className="mxst-error" role="alert">
        <p>{storeErrorCopy(planError)}</p>
        <Button variant="secondary" size="sm" onClick={onRetryPlan}>Try again</Button>
      </div>
    );
  }
  if (!plan) return null;
  if (plan.orgPolicy === "unavailable") {
    // Not "no org": whether this app needs approval is unknown, so there is no Install to press.
    return (
      <div className="mxst-error" role="alert">
        <p>Couldn't check whether this app needs approval. Nothing was installed.</p>
        <Button variant="secondary" size="sm" onClick={onRetryPlan}>Check again</Button>
      </div>
    );
  }
  if (plan.org?.decision === "approval_required") return <OrgApprovalRequest key={plan.planId} client={client} plan={{ ...plan, org: plan.org }} onStale={onRetryPlan} />;
  if (plan.incompatible) {
    // Codex r6 P1-6: the host's system update where it has one, otherwise where to find it.
    return (
      <div className="mxst-banner" role="alert">
        Needs Matrix {plan.incompatible.minVersion} or newer · {plan.computer.name} runs {plan.incompatible.currentVersion}.
        {onUpdateSystem ? <Button variant="secondary" size="sm" onClick={onUpdateSystem}>Open system update</Button> : ` Update ${plan.computer.name} from Settings › System.`}
      </div>
    );
  }
  return null;
}

function InstallBody({ client, appName, planError, plan, step, steps, job, stalled, inventory, skipped, gate, connect, starting, onRetryPlan, onConnect, onRetryInventory, onSkip, onStep, onInstall, onClose, onRetryInstall, onCheckAgain, onOpen, onUpdateSystem }: {
  client: StoreClient; appName: string;
  /** The host's system update (StorePort.updateSystem), for a release this computer is too old for. */
  onUpdateSystem?(): void;
  planError: string | null; plan: StoreInstallPlan | null; step: InstallStep | null; steps: InstallStep[]; job: StoreInstallJob | null; stalled: boolean;
  inventory: InstallDialogProps["inventory"]; skipped: StoreWorksWith[]; gate: InventoryGate; connect: ConnectState; starting: boolean;
  onRetryPlan(): void; onConnect(service: string): void; onRetryInventory(): void; onSkip(): void; onStep(step: InstallStep): void; onInstall(): void; onClose(): void;
  onRetryInstall(): void; onCheckAgain(): void; onOpen(path: string, name: string): void;
}) {
  const blocked = planBlocker({ client, appName, planError, plan, onRetryPlan, onUpdateSystem });
  if (blocked || !plan || !step) return blocked ?? <p className="mxst-muted" aria-busy="true">Preparing the install…</p>;
  return (
    <>
      <Stepper steps={steps} current={step} />
      {step === "integrations" ? (
        <IntegrationsStep plan={plan} inventory={inventory} gate={gate} connect={connect} onConnect={onConnect} onRetryInventory={onRetryInventory}
          onSkip={onSkip} onContinue={() => onStep("permissions")} />
      ) : step === "permissions" ? (
        <PermissionsStep plan={plan} skipped={skipped} gate={gate} onRetryInventory={onRetryInventory} onInstall={onInstall} busy={starting}
          onBack={steps.includes("integrations") ? () => onStep("integrations") : undefined} />
      ) : job ? (
        <ProgressStep plan={plan} job={job} stalled={stalled} onHide={onClose} onRetry={onRetryInstall} onCheckAgain={onCheckAgain} onOpen={() => { if (job.launchPath) onOpen(job.launchPath, plan.name); onClose(); }} />
      ) : null}
    </>
  );
}

export function InstallDialog({ listing, source, client, port, inventory, refreshInventory, onInstalled, onOpen, onClose, onBackgroundJob }: InstallDialogProps) {
  const [plan, setPlan] = useState<StoreInstallPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [step, setStep] = useState<InstallStep | null>(null);
  const [job, setJob] = useState<StoreInstallJob | null>(null);
  const [poll, setPoll] = useState(POLL_HEALTHY);
  const [starting, setStarting] = useState(false);
  const [connect, setConnect] = useState<ConnectState>(null);
  const [attempt, setAttempt] = useState(0);
  // Services whose sign-in just succeeded count as connected while the inventory refresh is in
  // flight, so they are never sent as skipped (and installed without their permissions).
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const effectiveInventory = useMemo(() => confirmed.length === 0 ? inventory
    : [...(inventory ?? []), ...confirmed.map(service => ({ service, status: "active" }))], [inventory, confirmed]);
  // The owner chose to install without the services the dialog could not check.
  const [withoutInventory, setWithoutInventory] = useState(false);
  // Services the owner chose to install without. The choice outlives a later connection.
  const [ownerSkipped, setOwnerSkipped] = useState<string[]>([]);
  // One list for the review and for the request, so what is sent is what was shown.
  const skipped = useMemo(() => plan ? reviewedSkips(plan.integrations, effectiveInventory, ownerSkipped) : [], [plan, effectiveInventory, ownerSkipped]);
  const gate: InventoryGate = !plan || plan.integrations.length === 0 || Array.isArray(inventory) || withoutInventory ? "ready"
    : inventory === null ? "failed" : "loading";
  const connectAbort = useRef<AbortController | null>(null);
  const installedJobId = useRef<string | null>(null);
  // Closed while the start request was in flight: its answer is handed to the page, not this dialog.
  const closedRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setPlan(null); setPlanError(null); setJob(null); setOwnerSkipped([]); setPoll(POLL_HEALTHY);
    client.installPlan(listing.id, controller.signal).then(
      next => { if (controller.signal.aborted) return; setPlan(next); setStep(installSteps(next)[0]!); },
      (error: unknown) => { if (!controller.signal.aborted) setPlanError(codeOf(error)); },
    );
    return () => controller.abort();
  }, [client, listing.id, attempt]);

  useEffect(() => () => connectAbort.current?.abort(), []);

  // Install is never optimistic: progress comes only from the job the gateway reports.
  useEffect(() => {
    if (!job || isTerminal(job) || poll.stalled) return;
    const controller = new AbortController();
    const settle = (next: StoreInstallJob) => {
      setJob(next);
      setPoll(current => (current.failures === 0 && !current.stalled ? current : POLL_HEALTHY));
      if (next.state === "installed" && installedJobId.current !== next.id) { installedJobId.current = next.id; onInstalled(next); }
    };
    const timer = setTimeout(() => {
      client.installJob(job.id, controller.signal).then(
        next => { if (!controller.signal.aborted) settle(next); },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[store] install status unavailable", codeOf(error));
          if (!isPermanentJobError(codeOf(error))) {
            // An outage: wait longer each time, and stop asking after a bounded number of tries.
            setPoll(current => ({ failures: current.failures + 1, stalled: current.failures + 1 >= JOB_POLL_MAX_FAILURES }));
            return;
          }
          // The job is gone for good (it expired). What is installed on the computer says how it ended.
          client.installed(controller.signal).then(
            page => { if (!controller.signal.aborted) settle(settleLostJob(job, page.items)); },
            (reason: unknown) => {
              if (controller.signal.aborted) return;
              console.warn("[store] installed apps unavailable", codeOf(reason));
              setPoll({ failures: 0, stalled: true });
            },
          );
        },
      );
    }, jobPollDelay(JOB_POLL_MS, poll.failures));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, job, poll, onInstalled]);


  const startConnect = (service: string) => {
    connectAbort.current?.abort();
    const controller = new AbortController();
    connectAbort.current = controller;
    setConnect({ service, status: "connecting" });
    port.connect(service, controller.signal).then(
      result => {
        if (controller.signal.aborted) return;
        if (result === "connected") { setConfirmed(prev => (prev.includes(service) ? prev : [...prev, service])); setConnect(null); refreshInventory(); }
        else setConnect({ service, status: "failed", reason: result });
      },
      () => { if (!controller.signal.aborted) setConnect({ service, status: "failed", reason: "unknown" }); },
    );
  };

  const skip = () => {
    if (!plan) return;
    // A sign-in still open is fenced off: finishing it later must not connect what was skipped.
    connectAbort.current?.abort();
    setConnect(null);
    setOwnerSkipped(skippedServices(plan.integrations, effectiveInventory).map(s => s.id));
    if (gate === "failed") setWithoutInventory(true);
    setStep("permissions");
  };

  // Back to Integrations means the owner is revising: an earlier "Install without" no longer holds
  // (a sign-in still open was already aborted by Skip, so nothing connects behind their back).
  const goToStep = (next: InstallStep) => {
    if (next === "integrations") { setOwnerSkipped([]); setWithoutInventory(false); }
    setStep(next);
  };

  const install = () => {
    if (!plan) return;
    setStarting(true);
    client.installStart({ type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: skipped.map(s => s.id), shareWithOrg: false, ...(source ? { source } : {}) }).then(
      next => {
        if (next.state === "installed" && installedJobId.current !== next.id) { installedJobId.current = next.id; onInstalled(next); }
        if (closedRef.current) {
          if (!isTerminal(next)) onBackgroundJob?.(next.id, next);
          return;
        }
        setJob(next); setStep("progress"); setStarting(false);
      },
      (error: unknown) => { if (closedRef.current) return; setStarting(false); setPlanError(codeOf(error)); },
    );
  };

  const close = () => { closedRef.current = true; onClose(job && !isTerminal(job) ? job.id : null, job && !isTerminal(job) ? job : null); };
  const steps = plan ? installSteps(plan) : [];
  return (
    <Dialog open onClose={close} aria-label={`Install ${listing.name}`} className="matrix-store mxst-dialog" style={{ maxWidth: 560 }}>
      <header className="mxst-dialog__head">
        <StoreAppIcon src={port.iconUrl(listing.icon)} name={listing.name} size={40} />
        <div><h2 className="mxst-dialog__title">Get {listing.name}</h2>{plan ? <p className="mxst-muted">Installs on {plan.computer.name}</p> : null}</div>
        <Button variant="ghost" size="sm" className="mxst-dialog__close" aria-label="Close" onClick={close}>✕</Button>
      </header>
      <InstallBody client={client} appName={listing.name} onUpdateSystem={port.updateSystem ? () => port.updateSystem?.() : undefined} planError={planError} plan={plan} step={step} steps={steps} job={job} stalled={poll.stalled} onCheckAgain={() => setPoll(POLL_HEALTHY)} inventory={effectiveInventory} skipped={skipped} gate={gate} connect={connect} starting={starting}
        onRetryPlan={() => setAttempt(n => n + 1)} onConnect={startConnect} onRetryInventory={refreshInventory} onSkip={skip} onStep={goToStep} onInstall={install} onClose={close}
        onRetryInstall={() => { setJob(null); setAttempt(n => n + 1); }} onOpen={onOpen} />
    </Dialog>
  );
}
