"use client";

import { Check, KeyRound, Sparkles } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "../Button.js";
import { ComputerBindingContext, computerBindingKey, useComputerBinding, type ComputerBinding, type ComputerBindingSource } from "../computers/computer-binding.js";
import { randomUUID } from "../random-uuid.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind, type AgentMarkKind, type PillTone } from "../studio/primitives/primitive-model.js";
import { consentForBinding, type FirstRunProviderConsentAttempt,
  type FirstRunProviderConsentOutcome, type FirstRunProviderConsentResult, type FirstRunProviderConsentStore } from "./first-run-provider-consent.js";
import "./first-run-providers.css";

const labels = {
  signed_in: "Signed in", needs_sign_in: "Needs sign-in", not_installed: "Not installed",
  unavailable: "Unavailable", checking: "Checking", ready: "Ready", credit_required: "Credit required",
  found: "Found",
} as const;

const tones: Partial<Record<keyof typeof labels, PillTone>> = {
  signed_in: "done", ready: "done", found: "info", needs_sign_in: "needs-you", credit_required: "needs-you",
};

interface ProviderRow {
  id: string;
  label: string;
  harness?: AgentMarkKind;
  status: Exclude<keyof typeof labels, "found">;
  /** The selected runtime's model label. A Ready row with a model has canonical picker readiness. */
  modelLabel?: string;
}

export interface FirstRunProviderStatus {
  providers: readonly ProviderRow[];
  /** A verified empty observation, as opposed to a runtime that cannot inspect native logins. */
  loginDiscovery?: "none";
  adoption?: {
    id: string;
    expiresAt: string;
    logins: readonly { id: string; providerId: string; label: string }[];
  };
  /** Only supplied after the same runtime's canonical Chat catalog confirms a keyless Ready model. */
  freeStarter?: { modelId: string; modelLabel: string };
}

type AdoptionOffer = NonNullable<FirstRunProviderStatus["adoption"]>;

export interface FirstRunProviderPort {
  read(binding: ComputerBinding, signal: AbortSignal): Promise<FirstRunProviderStatus>;
  adopt(binding: ComputerBinding, attempt: FirstRunProviderConsentAttempt, signal: AbortSignal): Promise<FirstRunProviderConsentResult>;
  /** Checks the original attempt on the same authority without admitting an adoption. */
  reconcile(binding: ComputerBinding, attempt: FirstRunProviderConsentAttempt, signal: AbortSignal): Promise<FirstRunProviderConsentResult>;
}

export interface FirstRunProviderStepProps {
  computer: { id: string; label: string };
  otherComputerLabel?: string;
  port: FirstRunProviderPort;
  consentStore: FirstRunProviderConsentStore;
  onOpenSettings(binding: ComputerBinding, providerId?: string): void;
  onOpenMatrixAi?(binding: ComputerBinding): void;
  onUseFreeStarter?(binding: ComputerBinding, modelId: string): void;
  onInstallHarness?(binding: ComputerBinding, harness: AgentMarkKind): void;
  onSkip(): void;
  onContinue(): void;
}

const steps = ["This computer", "Agents", "Logins", "Import", "Project"];
const loginList = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

function StepHeader({ onSkip, busy }: { onSkip(): void; busy?: boolean }) {
  return <header className="st-first-run-providers-header">
    <ol aria-label="Setup progress">
      {steps.map((step, index) => <li key={step} aria-current={index === 2 ? "step" : undefined}>
        <Pill tone={index < 2 ? "done" : index === 2 ? "info" : "neutral"}>
          {index < 2 && <Check size={12} aria-hidden="true" />} {index + 1} {step}
        </Pill>
      </li>)}
    </ol>
    <Button tone="studio" variant="ghost" size="sm" onClick={onSkip} disabled={busy}>Skip setup</Button>
  </header>;
}

export function FirstRunProviderStep(props: FirstRunProviderStepProps) {
  const source = useContext(ComputerBindingContext);
  const state = useComputerBinding();
  const binding = state.status === "bound" && state.binding.computerId === props.computer.id && !state.binding.signal.aborted
    ? state.binding : null;
  if (binding && source) {
    return <BoundFirstRunProviders key={computerBindingKey(binding)} {...props} binding={binding} source={source} />;
  }
  return <section className="st-first-run-providers" aria-label={`Providers on ${props.computer.label}`}>
    <StepHeader onSkip={props.onSkip} />
    <h2>Sign in your agents on {props.computer.label}</h2>
    <p role="status">{state.status === "connecting" && state.computerId === props.computer.id
      ? "Checking the selected computer…" : "Provider setup is unavailable on this computer."}</p>
  </section>;
}

function BoundFirstRunProviders({
  computer, otherComputerLabel, port, binding, source, consentStore, onOpenSettings, onOpenMatrixAi,
  onUseFreeStarter, onInstallHarness, onSkip, onContinue,
}: FirstRunProviderStepProps & { binding: ComputerBinding; source: ComputerBindingSource }) {
  const { status, readFailed, attempt, notice, busy, outcomes, currentSignal, confirm, retryRead, checkResult } =
    useFirstRunProviderSession(binding, source, port, consentStore);
  const offer = status?.adoption?.logins.length ? status.adoption : undefined;
  const showChoices = status?.loginDiscovery === "none" && !offer && !otherComputerLabel
    && !status.providers.some(row => row.status === "signed_in");
  const actionsBlocked = Boolean(attempt) || busy;
  const canContinue = status?.providers.some(row => row.status === "ready" && Boolean(row.modelLabel));

  function openSettings(providerId?: string) {
    if (!currentSignal()) return;
    if (providerId) onOpenSettings(binding, providerId);
    else onOpenSettings(binding);
  }

  const rows = status && <FirstRunProviderRows computerLabel={computer.label} otherComputer={Boolean(otherComputerLabel)}
    status={status} blocked={actionsBlocked} onOpenSettings={openSettings} onInstallHarness={onInstallHarness && (harness => {
      if (currentSignal()) onInstallHarness(binding, harness);
    })} />;

  return <section className="st-first-run-providers" data-view={showChoices ? "choices" : otherComputerLabel ? "other-computer" : undefined}
    aria-label={`Providers on ${computer.label}`}>
    <StepHeader onSkip={onSkip} busy={busy} />
    <h2>{showChoices ? "How should agents think?" : otherComputerLabel ? `Agents and logins on ${computer.label}` : `Sign in your agents on ${computer.label}`}</h2>
    {status && <p>{showChoices
      ? `No agent login was found on ${computer.label}. Pick one. You can add others later in Settings › Agents & providers.`
      : otherComputerLabel ? `Each computer has its own agents and logins. ${otherComputerLabel} stays as it is.`
        : offer ? "Each agent uses its own account, or Matrix AI. Matrix found logins already on this computer."
          : "Each agent uses its own account, or Matrix AI."}</p>}
    {!status && <p role={readFailed ? "alert" : "status"}>{readFailed ? "Provider status is unavailable." : "Checking providers…"}</p>}
    {showChoices ? <FirstRunProviderChoices computerLabel={computer.label} status={status} blocked={actionsBlocked}
      onOpenSettings={openSettings} onOpenMatrixAi={onOpenMatrixAi && (() => {
        if (currentSignal()) onOpenMatrixAi(binding);
      })} onUseFreeStarter={onUseFreeStarter && (modelId => {
        if (currentSignal()) onUseFreeStarter(binding, modelId);
      })}>{rows}</FirstRunProviderChoices> : rows}
    {otherComputerLabel && status?.loginDiscovery === "none" && <p className="st-first-run-provider-note">
      Existing logins found on {computer.label}: none. Matrix never copies logins between computers.
    </p>}
    {offer && !actionsBlocked && <FirstRunConsentReview key={offer.id} offer={offer}
      computerLabel={computer.label} onConfirm={() => confirm(offer)} />}
    {notice && <p role="status">{notice}</p>}
    {busy && <p role="status">Confirming provider connections…</p>}
    {outcomes && <ul className="st-first-run-provider-outcomes" aria-label="Confirmation results">
      {outcomes.map(({ loginId, label, state }) => <li key={loginId}>{label} · {outcomeLabels[state]}</li>)}
    </ul>}
    {attempt && <Button tone="studio" size="sm" disabled={busy} onClick={checkResult}>Check result</Button>}
    {readFailed && <Button tone="studio" variant="outline" size="sm" disabled={actionsBlocked} onClick={retryRead}>Check again</Button>}
    {canContinue && status && <Button tone="studio" size="sm" disabled={actionsBlocked}
      onClick={() => { if (currentSignal()) onContinue(); }}>Continue</Button>}
  </section>;
}

function FirstRunConsentReview({ computerLabel, offer, onConfirm }: {
  computerLabel: string;
  offer: AdoptionOffer;
  onConfirm(): void;
}) {
  const consentTitle = useId();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return <Button tone="studio" size="sm" variant="outline"
    onClick={() => setDismissed(false)}>Review existing logins</Button>;
  const loginNames = loginList.format(offer.logins.map(login => login.label));
  return <section className="st-first-run-provider-consent" aria-labelledby={consentTitle}>
    <h3 id={consentTitle}>Use your existing logins on {computerLabel}?</h3>
    <p>{loginNames} will run in Matrix with the existing logins on {computerLabel}. Matrix does not copy or upload these logins. Skip setup leaves them untouched.</p>
    <div className="st-first-run-provider-consent-actions">
      <Button tone="studio" size="sm" onClick={onConfirm}>Use existing logins</Button>
      <Button tone="studio" size="sm" variant="ghost" onClick={() => setDismissed(true)}>Cancel</Button>
    </div>
  </section>;
}

const outcomeLabels: Record<FirstRunProviderConsentOutcome, string> = {
  adopted: "Login connected",
  unavailable: "Existing login unavailable",
  review_required: "Login needs review",
};

function useFirstRunProviderSession(
  binding: ComputerBinding, source: ComputerBindingSource, port: FirstRunProviderPort, consents: FirstRunProviderConsentStore,
) {
  const lifetime = useRef<AbortController | null>(null);
  const pendingRead = useRef<AbortController | null>(null);
  const confirming = useRef(false);
  const [status, setStatus] = useState<FirstRunProviderStatus | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<readonly { loginId: string; label: string; state: FirstRunProviderConsentOutcome }[] | null>(null);
  const pending = useSyncExternalStore(consents.subscribe, consents.current, consents.current);
  const attempt = consentForBinding(pending, binding);

  const isCurrent = useCallback((signal: AbortSignal) => {
    const active = source.current();
    return !signal.aborted && !binding.signal.aborted && active.status === "bound" && active.binding === binding;
  }, [source, binding]);

  const read = useCallback(async (scope: AbortSignal) => {
    if (!isCurrent(scope)) return;
    pendingRead.current?.abort();
    const request = new AbortController();
    pendingRead.current = request;
    const signal = AbortSignal.any([scope, binding.signal, request.signal]);
    setStatus(null);
    setReadFailed(false);
    try {
      const current = await port.read(binding, signal);
      if (isCurrent(signal)) setStatus(current);
    } catch (error: unknown) {
      if (!isCurrent(signal)) return;
      console.warn("[onboarding] Provider status unavailable", error instanceof Error ? error.name : "UnknownError");
      setReadFailed(true);
    } finally {
      if (pendingRead.current === request) pendingRead.current = null;
    }
  }, [binding, isCurrent, port]);

  useLayoutEffect(() => {
    const view = new AbortController();
    lifetime.current = view;
    return () => { view.abort(); lifetime.current = null; };
  }, [binding]);

  useEffect(() => {
    const view = lifetime.current;
    if (view) void read(view.signal);
  }, [binding, read]);

  function currentSignal() {
    const view = lifetime.current;
    return view && isCurrent(view.signal) ? AbortSignal.any([view.signal, binding.signal]) : null;
  }

  async function submit(action: "adopt" | "reconcile", consent: NonNullable<typeof attempt>, signal: AbortSignal) {
    if (confirming.current || !isCurrent(signal)) return;
    confirming.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const result = await port[action](binding, consent.input, signal);
      if (!isCurrent(signal)) return;
      if (result.state === "pending") {
        setNotice("The confirmation is still pending.");
        return;
      }
      if (result.state === "settled") {
        setOutcomes(consent.providers.map(provider => ({
          ...provider,
          state: result.results.find(outcome => outcome.loginId === provider.loginId)?.status ?? "unavailable",
        })));
      } else {
        setNotice("Review the current logins before confirming again.");
      }
      setStatus(null);
      consents.finish(consent);
      await read(signal);
    } catch (error: unknown) {
      if (!isCurrent(signal)) return;
      console.warn("[onboarding] Provider consent unavailable", error instanceof Error ? error.name : "UnknownError");
      setNotice("The confirmation result is unavailable.");
    } finally {
      confirming.current = false;
      setBusy(false);
    }
  }

  function confirm(offer: AdoptionOffer) {
    const signal = currentSignal();
    if (!signal || confirming.current) return;
    if (!(Date.parse(offer.expiresAt) > Date.now())) {
      setNotice("Review the current logins before confirming again.");
      void read(signal);
      return;
    }
    const consent = {
      scope: { computerId: binding.computerId, kind: binding.kind, target: binding.target },
      input: { offerId: offer.id, loginIds: offer.logins.map(login => login.id), idempotencyKey: randomUUID() },
      providers: offer.logins.map(({ id: loginId, label }) => ({ loginId, label })),
    };
    if (!consents.begin(consent)) {
      setNotice("Check earlier confirmation results before starting another.");
      return;
    }
    setOutcomes(null);
    void submit("adopt", consent, signal);
  }

  function retryRead() {
    const signal = currentSignal();
    if (signal) void read(signal);
  }

  function checkResult() {
    const signal = currentSignal();
    if (signal && attempt) void submit("reconcile", attempt, signal);
  }

  return { status, readFailed, attempt, notice, busy, outcomes, currentSignal, confirm, retryRead, checkResult };
}


function FirstRunProviderRows({ computerLabel, otherComputer, status, blocked, onOpenSettings, onInstallHarness }: {
  computerLabel: string;
  otherComputer: boolean;
  status: FirstRunProviderStatus;
  blocked: boolean;
  onOpenSettings(id: string): void;
  onInstallHarness?(harness: AgentMarkKind): void;
}) {
  const detailByStatus = {
    found: `Existing login on ${computerLabel}`,
    needs_sign_in: otherComputer ? `Installed · no login on ${computerLabel}` : "Sign-in required",
    not_installed: `Missing on ${computerLabel}`,
  } as Partial<Record<keyof typeof labels, string>>;
  return <ul className="st-first-run-provider-list" aria-label="Provider status">{status.providers.map(row => {
    const state = status.adoption?.logins.some(login => login.providerId === row.id) ? "found" : row.status;
    const harness = row.harness ?? (isAgentMarkKind(row.id) ? row.id : undefined);
    const detail = row.modelLabel ?? detailByStatus[state];
    return <li key={row.id}>
      {harness && <span aria-hidden="true"><AgentMark agent={harness} /></span>}
      <span className="st-first-run-provider-label">
        <strong>{row.label}</strong>{detail && <span>{detail}</span>}
      </span>
      <Pill tone={tones[state]}>{labels[state]}</Pill>
      {state === "needs_sign_in" && <Button tone="studio" variant="outline" size="sm" disabled={blocked}
        aria-label={otherComputer ? `Sign in on ${computerLabel} with ${row.label}` : `Choose an account for ${row.label}`}
        onClick={() => onOpenSettings(row.id)}>
        {otherComputer ? `Sign in on ${computerLabel}` : "Choose…"}
      </Button>}
      {state === "not_installed" && harness && onInstallHarness && <Button tone="studio" variant="outline" size="sm"
        aria-label={`Install ${row.label} on ${computerLabel}`} disabled={blocked}
        onClick={() => onInstallHarness(harness)}>Install</Button>}
    </li>;
  })}</ul>;
}

function FirstRunProviderChoices({ computerLabel, status, blocked, onOpenSettings, onOpenMatrixAi, onUseFreeStarter, children }: {
  computerLabel: string;
  status: FirstRunProviderStatus;
  blocked: boolean;
  onOpenSettings(): void;
  onOpenMatrixAi?(): void;
  onUseFreeStarter?(modelId: string): void;
  children: ReactNode;
}) {
  const matrixStatus = status.providers.find(row => row.id === "matrix-ai")?.status;
  const { freeStarter } = status;
  return <>
    <div className="st-first-run-provider-choices">
      <div data-choice="matrix">
        <Sparkles size={20} aria-hidden="true" />
        <h3>Matrix AI</h3>
        <p>Managed models with starter credit. Sign in to Matrix to start.</p>
        {matrixStatus && matrixStatus !== "needs_sign_in" && <Pill tone={tones[matrixStatus]}>{labels[matrixStatus]}</Pill>}
        <Button tone="studio" size="sm" disabled={blocked || !onOpenMatrixAi || (matrixStatus !== "needs_sign_in" && matrixStatus !== "ready")}
          onClick={onOpenMatrixAi}>
          {matrixStatus === "ready" ? "Use Matrix AI" : "Sign in and use Matrix AI"}
        </Button>
      </div>
      <div>
        <KeyRound size={20} aria-hidden="true" />
        <h3>Your own account</h3>
        <p>Claude subscription, ChatGPT/Codex, an API key or OpenRouter. Sign in through each agent.</p>
        <Button tone="studio" variant="outline" size="sm" disabled={blocked} onClick={() => onOpenSettings()}>Choose provider…</Button>
      </div>
      <div>
        <span aria-hidden="true"><AgentMark agent="opencode" /></span>
        <h3>Free starter</h3>
        <p>{freeStarter ? `OpenCode with ${freeStarter.modelLabel}. No account needed.` : "OpenCode with its free model. No account needed."}</p>
        <Button tone="studio" variant="outline" size="sm" disabled={blocked || !freeStarter || !onUseFreeStarter}
          onClick={() => { if (freeStarter) onUseFreeStarter?.(freeStarter.modelId); }}>Use the free starter</Button>
      </div>
    </div>
    <details className="st-first-run-provider-details"><summary>Provider status on {computerLabel}</summary>{children}</details>
  </>;
}
