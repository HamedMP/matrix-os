import { useEffect, useRef, useState, useMemo } from "react";
import {
  STORE_CONNECT_FAILURE_COPY,
  storeErrorCopy,
  type StoreConnectFailure,
  type StoreConnection,
  type StoreInstallJob,
  type StoreInstallPlan,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { Dialog } from "../Dialog.js";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort } from "./store-port.js";
import { OrgApprovalRequest } from "./OrgApprovalRequest.js";
import { humanizeAction, installSteps, isServiceConnected, isTerminal, joinNames, progressLines, skippedServices, type InstallStep } from "./install-model.js";
import { Button } from "../Button.js";

const JOB_POLL_MS = 400;

export interface InstallDialogProps {
  listing: StoreListingView;
  client: StoreClient;
  port: Pick<StorePort, "connect" | "iconUrl">;
  inventory: StoreConnection[] | null | undefined;
  refreshInventory(): void;
  onInstalled(job: StoreInstallJob): void;
  onOpen(path: string, name: string): void;
  /** `pendingJobId` names an install still running when the dialog is hidden, so the page can keep following it. */
  onClose(pendingJobId?: string | null): void;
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

function IntegrationsStep({ plan, inventory, connect, onConnect, onSkip, onContinue }: {
  plan: StoreInstallPlan; inventory: InstallDialogProps["inventory"]; connect: ConnectState;
  onConnect(service: string): void; onSkip(): void; onContinue(): void;
}) {
  const connected = plan.integrations.filter(s => isServiceConnected(s.id, inventory));
  const missing = skippedServices(plan.integrations, inventory);
  return (
    <section aria-labelledby="mxst-install-integrations">
      <h3 id="mxst-install-integrations" className="mxst-dialog__heading">
        {/* Figma 79.5: "2 of 3 integrations connected." (the count only when the inventory is known). */}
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
                <Button variant="secondary" size="sm" disabled={connect?.status === "connecting"} aria-busy={connect?.service === service.id && connect.status === "connecting"} aria-label={failed || (connect?.service === service.id && connect.status === "connecting") ? undefined : `Connect ${service.name}`} onClick={() => onConnect(service.id)}>
                  {connect?.service === service.id && connect.status === "connecting" ? "Waiting for sign-in…" : failed ? "Try again" : "Connect"}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {missing.length > 0 ? <p className="mxst-muted">Without {joinNames(missing.map(s => s.name))}, the app runs in limited mode until you connect {missing.length === 1 ? "it" : "them"}.</p> : null}
      <p className="mxst-muted mxst-dialog__foot-note">Uses Matrix integrations. Revoke any time in Settings › Integrations.</p>
      <div className="mxst-dialog__actions">
        {missing.length > 0 ? <Button variant="ghost" size="sm" onClick={onSkip}>Install without {joinNames(missing.map(s => s.name))}</Button> : null}
        <Button variant="primary" size="sm" disabled={missing.length > 0 && connect?.status === "connecting"} onClick={onContinue}>Continue</Button>
      </div>
    </section>
  );
}

function PermissionsStep({ plan, inventory, onInstall, onBack, busy }: {
  plan: StoreInstallPlan; inventory: InstallDialogProps["inventory"]; onInstall(): void;
  /** Back to Integrations (79.6); absent when the app has no integrations step. */
  onBack?(): void; busy: boolean;
}) {
  const skipped = skippedServices(plan.integrations, inventory);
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
        <p key={service.id} className="mxst-banner" role="note">{service.name} isn't connected. {plan.name} works in limited mode until you connect it.</p>
      ))}
      <p className="mxst-muted">Runs on {plan.computer.name}, in the sandboxed app runtime. Its data lives in your Matrix database.</p>
      <div className="mxst-dialog__actions">
        {onBack ? <Button variant="ghost" size="sm" disabled={busy} onClick={onBack}>Back</Button> : null}
        <Button variant="primary" size="sm" disabled={busy} onClick={onInstall}>{plan.alreadyInstalled ? "Reinstall" : "Allow and install"}</Button>
      </div>
    </section>
  );
}

function limitedNames(plan: StoreInstallPlan, job: StoreInstallJob): string[] {
  const limited = new Set(job.limitedBy);
  return plan.integrations.filter(s => limited.has(s.id)).map(s => s.name);
}

function ProgressStep({ plan, job, onHide, onRetry, onOpen }: { plan: StoreInstallPlan; job: StoreInstallJob; onHide(): void; onRetry(): void; onOpen(): void }) {
  const lines = progressLines(job, plan.integrations);
  const done = job.state === "installed";
  const failed = job.state === "failed";
  return (
    <section aria-labelledby="mxst-install-progress" aria-live="polite">
      {done ? (
        <>
          <h3 id="mxst-install-progress" className="mxst-dialog__heading mxst-settle">{plan.name} is installed</h3>
          <p className="mxst-muted">On {plan.computer.name} · version {job.version}</p>
        </>
      ) : failed ? (
        <h3 id="mxst-install-progress" className="mxst-dialog__heading">{plan.name} didn't install · Nothing was changed on {plan.computer.name}{job.errorCode === "changed" ? ". A new version came out while it was installing; try again to review it." : ""}</h3>
      ) : (
        <>
          <h3 id="mxst-install-progress" className="mxst-dialog__heading">Installing {plan.name}</h3>
          <p className="mxst-muted">On {plan.computer.name}</p>
        </>
      )}
      {!done ? <div className="mxst-progress" role="progressbar" aria-valuemin={0} aria-valuemax={lines.length} aria-valuenow={job.stepsDone}><span style={{ width: `${(job.stepsDone / lines.length) * 100}%` }} /></div> : null}
      <ol className="mxst-progress-lines">
        {lines.map((line, i) => (
          <li key={line} data-state={i < job.stepsDone ? "done" : failed && job.failedStep === i ? "failed" : "todo"}>{line}{failed && job.failedStep === i ? " · didn't finish" : ""}</li>
        ))}
      </ol>
      {done && job.limitedBy.length > 0 ? (
        <p className="mxst-banner" role="note">Limited until you connect {joinNames(limitedNames(plan, job))}.</p>
      ) : null}
      <div className="mxst-dialog__actions">
        {done ? <><Button variant="ghost" size="sm" onClick={onHide}>Done</Button><Button variant="primary" size="sm" onClick={onOpen}>Open {plan.name}</Button></>
          : failed ? <Button variant="primary" size="sm" onClick={onRetry}>Try again</Button>
          : <><span className="mxst-muted">You can close this. It keeps installing.</span><Button variant="ghost" size="sm" onClick={onHide}>Hide</Button></>}
      </div>
    </section>
  );
}

function InstallBody({ client, planError, plan, step, steps, job, inventory, connect, starting, onRetryPlan, onConnect, onStep, onInstall, onClose, onRetryInstall, onOpen }: {
  client: StoreClient;
  planError: string | null; plan: StoreInstallPlan | null; step: InstallStep | null; steps: InstallStep[]; job: StoreInstallJob | null;
  inventory: InstallDialogProps["inventory"]; connect: ConnectState; starting: boolean;
  onRetryPlan(): void; onConnect(service: string): void; onStep(step: InstallStep): void; onInstall(): void; onClose(): void;
  onRetryInstall(): void; onOpen(path: string, name: string): void;
}) {
  if (planError) {
    return (
      <div className="mxst-error" role="alert">
        <p>{storeErrorCopy(planError)}</p>
        <Button variant="secondary" size="sm" onClick={onRetryPlan}>Try again</Button>
      </div>
    );
  }
  if (!plan || !step) return <p className="mxst-muted" aria-busy="true">Preparing the install…</p>;
  if (plan.org?.decision === "approval_required") return <OrgApprovalRequest client={client} plan={{ ...plan, org: plan.org }} />;
  if (plan.incompatible) {
    return <div className="mxst-banner" role="alert">Needs Matrix {plan.incompatible.minVersion} or newer · {plan.computer.name} runs {plan.incompatible.currentVersion}. Update {plan.computer.name} from Settings → System.</div>;
  }
  return (
    <>
      <Stepper steps={steps} current={step} />
      {step === "integrations" ? (
        <IntegrationsStep plan={plan} inventory={inventory} connect={connect} onConnect={onConnect} onSkip={() => onStep("permissions")} onContinue={() => onStep("permissions")} />
      ) : step === "permissions" ? (
        <PermissionsStep plan={plan} inventory={inventory} onInstall={onInstall} busy={starting}
          onBack={steps.includes("integrations") ? () => onStep("integrations") : undefined} />
      ) : job ? (
        <ProgressStep plan={plan} job={job} onHide={onClose} onRetry={onRetryInstall} onOpen={() => { if (job.launchPath) onOpen(job.launchPath, plan.name); onClose(); }} />
      ) : null}
    </>
  );
}

export function InstallDialog({ listing, client, port, inventory, refreshInventory, onInstalled, onOpen, onClose }: InstallDialogProps) {
  const [plan, setPlan] = useState<StoreInstallPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [step, setStep] = useState<InstallStep | null>(null);
  const [job, setJob] = useState<StoreInstallJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [connect, setConnect] = useState<ConnectState>(null);
  const [attempt, setAttempt] = useState(0);
  // Services whose sign-in just succeeded count as connected while the inventory refresh is in
  // flight, so they are never sent as skipped (and installed without their permissions).
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const effectiveInventory = useMemo(() => confirmed.length === 0 ? inventory
    : [...(inventory ?? []), ...confirmed.map(service => ({ service, status: "active" }))], [inventory, confirmed]);
  const connectAbort = useRef<AbortController | null>(null);
  const installedJobId = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setPlan(null); setPlanError(null); setJob(null);
    client.installPlan(listing.id, controller.signal).then(
      next => { if (controller.signal.aborted) return; setPlan(next); setStep(installSteps(next)[0]!); },
      (error: unknown) => { if (!controller.signal.aborted) setPlanError(codeOf(error)); },
    );
    return () => controller.abort();
  }, [client, listing.id, attempt]);

  useEffect(() => () => connectAbort.current?.abort(), []);

  // Install is never optimistic: progress comes only from the job the gateway reports.
  useEffect(() => {
    if (!job || isTerminal(job)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.installJob(job.id, controller.signal).then(
        next => {
          if (controller.signal.aborted) return;
          setJob(next);
          if (next.state === "installed" && installedJobId.current !== next.id) { installedJobId.current = next.id; onInstalled(next); }
        },
        (error: unknown) => { if (!controller.signal.aborted) console.warn("[store] install status unavailable", codeOf(error)); setJob(current => current ? { ...current } : current); },
      );
    }, JOB_POLL_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, job, onInstalled]);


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

  const install = () => {
    if (!plan) return;
    setStarting(true);
    client.installStart({ type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped: skippedServices(plan.integrations, effectiveInventory).map(s => s.id), shareWithOrg: false }).then(
      next => {
        setJob(next); setStep("progress"); setStarting(false);
        if (next.state === "installed" && installedJobId.current !== next.id) { installedJobId.current = next.id; onInstalled(next); }
      },
      (error: unknown) => { setStarting(false); setPlanError(codeOf(error)); },
    );
  };

  const close = () => onClose(job && !isTerminal(job) ? job.id : null);
  const steps = plan ? installSteps(plan) : [];
  return (
    <Dialog open onClose={close} aria-label={`Install ${listing.name}`} className="matrix-store mxst-dialog" style={{ maxWidth: 560 }}>
      <header className="mxst-dialog__head">
        <StoreAppIcon src={port.iconUrl(listing.icon)} name={listing.name} size={40} />
        <div><h2 className="mxst-dialog__title">Get {listing.name}</h2>{plan ? <p className="mxst-muted">Installs on {plan.computer.name}</p> : null}</div>
        <Button variant="ghost" size="sm" className="mxst-dialog__close" aria-label="Close" onClick={close}>✕</Button>
      </header>
      <InstallBody client={client} planError={planError} plan={plan} step={step} steps={steps} job={job} inventory={effectiveInventory} connect={connect} starting={starting}
        onRetryPlan={() => setAttempt(n => n + 1)} onConnect={startConnect} onStep={setStep} onInstall={install} onClose={close}
        onRetryInstall={() => { setJob(null); setAttempt(n => n + 1); }} onOpen={onOpen} />
    </Dialog>
  );
}
