import { useMemo, useState, useSyncExternalStore } from "react";
import { Brain } from "lucide-react";
import type { BrainOnboardingSummary } from "@matrix-os/contracts/brain";
import type { BrainFetch } from "../brain/brain-client.js";
import { DoneView } from "./DoneView.js";
import { LifeInterview } from "./LifeInterview.js";
import { createOnboardingClient, type OnboardingClient } from "./onboarding-client.js";
import { onboardingSteps } from "./onboarding-steps.js";
import { SuggestionsView } from "./SuggestionsView.js";
import { useHerOnboarding } from "./use-her-onboarding.js";
import "./her.css";

export interface HerOnboardingProps {
  /** The same host transport the Brain surface uses. */
  fetch?: BrainFetch;
  /** Tests pass a client directly. */
  client?: OnboardingClient;
  /** Leaves onboarding; an unfinished session resumes next time at its stage. */
  onClose(): void;
  /** Opens Ask in the Brain surface. */
  onAsk(): void;
}

const VISIBLE_STAGES = ["hello", "life", "suggestions", "done"] as const;

/**
 * "Meet your brain" (Figma C1, C2, C6, C8; typed path). Voice joins when WS-14's voice session exists,
 * sources (C3–C5) with 7B-L1/L2, and the rabbit hatch (C7) with WS-6; until then those steps are not shown.
 */
export function HerOnboarding({ fetch, client: injected, onClose, onAsk }: HerOnboardingProps) {
  const client = useMemo(() => injected ?? createOnboardingClient(fetch!), [injected, fetch]);
  const her = useHerOnboarding(client);
  const extraSteps = useSyncExternalStore(onboardingSteps.subscribe, onboardingSteps.list, onboardingSteps.list);
  const [extraIndex, setExtraIndex] = useState<number | null>(null);
  const [emptyDone, setEmptyDone] = useState<BrainOnboardingSummary | null>(null);

  const phase = her.phase;
  const session = phase.kind === "session" ? phase.session : null;
  const stage = phase.kind === "done" || emptyDone ? "done" : session?.stage ?? "hello";
  const progress = Math.max(0, VISIBLE_STAGES.indexOf(stage as (typeof VISIBLE_STAGES)[number]));

  const afterSuggestions = async () => {
    const counts = (await client.suggestions()).counts;
    if (counts.accepted === 0) {
      // Nothing accepted: say so and keep the suggestions one click away (O-7).
      setEmptyDone({ apps: [], notes: 0, noted: session?.noted.length ?? 0 });
      return;
    }
    if (extraSteps.length > 0) setExtraIndex(0);
    else her.finish();
  };
  const ExtraStep = extraIndex !== null ? extraSteps[extraIndex]?.component : undefined;

  let body;
  if (phase.kind === "loading") body = <p className="her-subtitle" aria-busy="true">Waking up your Brain…</p>;
  else if (phase.kind === "error") body = <p className="her-error" role="alert">{phase.message}</p>;
  else if (phase.kind === "done") body = <DoneView summary={phase.summary} onClose={onClose} onAsk={onAsk} onSeeSuggestions={onClose} />;
  else if (emptyDone) body = <DoneView summary={emptyDone} onClose={() => { void her.finish().then(onClose); }} onAsk={onAsk} onSeeSuggestions={() => setEmptyDone(null)} />;
  else if (ExtraStep) body = <ExtraStep onDone={() => (extraIndex! + 1 < extraSteps.length ? setExtraIndex(extraIndex! + 1) : her.finish())} />;
  else if (session?.stage === "hello") body = (
    <div className="her-stage">
      <div className="her-avatar" aria-hidden="true"><Brain size={56} /></div>
      <h1 className="her-title">Hi, I'm Matrix.</h1>
      <p className="her-subtitle">Tell me how your life works and I'll keep track of it with you. It takes about five minutes. You can stop any time.</p>
      <div className="her-footer"><button type="button" className="her-button her-button--primary" disabled={her.busy} onClick={her.begin}>Start</button></div>
    </div>
  );
  else if (session?.stage === "suggestions") body = <SuggestionsView client={client} onContinue={() => { void afterSuggestions(); }} onBack={her.backToLife} />;
  else if (session) body = <LifeInterview session={session} busy={her.busy} onAnswer={her.answer} onNoted={her.updateNoted} onDone={her.toSuggestions} />;

  return (
    <div className="her-root" role="region" aria-label="Meet your brain">
      <header className="her-topbar">
        <span className="her-brand">Matrix</span>
        <ol className="her-progress" aria-label={`Step ${progress + 1} of ${VISIBLE_STAGES.length}`}>
          {VISIBLE_STAGES.map((entry, index) => <li key={entry} className={index <= progress ? "is-done" : ""} />)}
        </ol>
        <span className="her-topbar__end">
          {session ? (
            session.notedBy.kind === "local_rules"
              ? <span className="her-pill her-pill--local">Processing on your computer</span>
              : <span className="her-pill">Noting with {session.notedBy.label}</span>
          ) : null}
          <button type="button" className="her-button her-button--ghost" onClick={onClose}>{stage === "done" ? "Close" : "Not now"}</button>
        </span>
      </header>
      {her.notice ? <p className="her-notice" role="status">{her.notice}</p> : null}
      <main className="her-body">{body}</main>
    </div>
  );
}
