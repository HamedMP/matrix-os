import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore, type ComponentType } from "react";
import { Brain } from "lucide-react";
import type { BrainOnboardingSummary } from "@matrix-os/contracts/brain";
import type { BrainFetch } from "../brain/brain-client.js";
import { DoneView } from "./DoneView.js";
import { useHerCompletionHost } from "./HerCompletionOverlayHost.js";
import { LifeInterview } from "./LifeInterview.js";
import { LearnedView } from "./LearnedView.js";
import { createOnboardingClient, type OnboardingClient } from "./onboarding-client.js";
import { onboardingSteps } from "./onboarding-steps.js";
import { SuggestionsView } from "./SuggestionsView.js";
import { useHerOnboarding } from "./use-her-onboarding.js";
import { useHerVoice } from "./use-her-voice.js";
import { voicePrivacyLine, voiceProcessingBadge } from "../voice/privacy-line.js";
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

const VISIBLE_STAGES = ["hello", "life", "learned", "suggestions", "done"] as const;

/**
 * "Meet your brain" (Figma C1, C2, C6, C8; typed path). Voice joins when WS-14's voice session exists,
 * sources (C3–C5) with 7B-L1/L2, and the rabbit hatch (C7) with WS-6; until then those steps are not shown.
 */
export function HerOnboarding({ fetch, client: injected, onClose, onAsk }: HerOnboardingProps) {
  const client = useMemo(() => injected ?? createOnboardingClient(fetch!), [injected, fetch]);
  const her = useHerOnboarding(client);
  const completionHost = useHerCompletionHost();
  const [origin] = useState(() => ({ client, completionHost }));
  const ownsFlow = origin.client === client && origin.completionHost?.scope === completionHost?.scope;
  const voice = useHerVoice(client, her.refresh);
  const extraSteps = useSyncExternalStore(onboardingSteps.subscribe, onboardingSteps.list, onboardingSteps.list);
  const [extraIndex, setExtraIndex] = useState<number | null>(null);
  const [emptyDone, setEmptyDone] = useState<BrainOnboardingSummary | null>(null);

  const phase = her.phase;
  const persistedSummary = phase.kind === "done" ? phase.summary : null;
  const presentCompletion = useEffectEvent((summary: BrainOnboardingSummary) => {
    origin.completionHost?.present({ summary, close: onClose, ask: onAsk });
  });
  useEffect(() => {
    if (persistedSummary && ownsFlow) presentCompletion(persistedSummary);
  }, [persistedSummary, ownsFlow]);
  const session = phase.kind === "session" ? phase.session : null;
  const stage = phase.kind === "done" || phase.kind === "summary" || emptyDone ? "done" : session?.stage ?? "hello";
  const progress = Math.max(0, VISIBLE_STAGES.indexOf(stage as (typeof VISIBLE_STAGES)[number]));

  const afterSuggestions = async () => {
    const counts = (await client.suggestions()).counts;
    if (counts.accepted === 0) {
      // Nothing accepted: say so and keep the suggestions one click away (O-7).
      setEmptyDone({ apps: [], notes: 0, noted: session?.noted.length ?? 0, people: 0 });
      return;
    }
    if (extraSteps.length > 0) setExtraIndex(0);
    else her.finish();
  };
  const ExtraStep = extraIndex !== null ? extraSteps[extraIndex]?.component : undefined;

  const finishEmpty = async () => {
    if (!(await her.finish())) return;
    if (origin.completionHost && !origin.completionHost.isCurrent()) return;
    origin.completionHost?.showDesktop();
    onClose();
  };

  if (origin.completionHost && (!ownsFlow || persistedSummary)) return null;

  const body = (
    <HerBody phase={phase} emptyDone={emptyDone} extraStep={ExtraStep} her={her} client={client} voice={voice}
      onClose={onClose} onAsk={onAsk} onAfterSuggestions={() => { void afterSuggestions(); }}
      onFinishEmpty={() => { void finishEmpty(); }}
      onExtraDone={() => (extraIndex! + 1 < extraSteps.length ? setExtraIndex(extraIndex! + 1) : her.finish())}
      onSeeSuggestionsAgain={() => setEmptyDone(null)} />
  );

  return (
    <div className="her-root" role="region" aria-label="Meet your brain">
      <header className="her-topbar">
        <span className="her-brand">Matrix</span>
        <ol className="her-progress" aria-label={`Step ${progress + 1} of ${VISIBLE_STAGES.length}`}>
          {VISIBLE_STAGES.map((entry, index) => <li key={entry} className={index <= progress ? "is-done" : ""} />)}
        </ol>
        <span className="her-topbar__end">
          {voice.talking && voice.locality ? <span className={`her-pill${voice.locality === "on_device" ? " her-pill--local" : ""}`}>{voiceProcessingBadge(voice.locality)}</span> : null}
          {session && !voice.talking ? (
            session.notedBy.kind === "local_rules"
              ? <span className="her-pill her-pill--local">Processing on your computer</span>
              : <span className="her-pill">Noting with {session.notedBy.label}</span>
          ) : null}
          <button type="button" className="her-button her-button--ghost" onClick={() => { void voice.stop(); onClose(); }}>{stage === "done" ? "Close" : "Not now"}</button>
        </span>
      </header>
      {her.notice ? <p className="her-notice" role="status">{her.notice}</p> : null}
      <main className="her-body">{body}</main>
    </div>
  );
}

function HelloView({ busy, onStart, voice }: { busy: boolean; onStart(): void; voice: ReturnType<typeof useHerVoice> }) {
  return (
    <div className="her-stage">
      <div className="her-avatar" aria-hidden="true"><Brain size={56} /></div>
      <h1 className="her-title">Hi, I'm Matrix.</h1>
      <p className="her-subtitle">Tell me how your life works and I'll keep track of it with you. It takes about five minutes. You can stop any time.</p>
      <div className="her-footer">
        {voice.available ? (
          <>
            <button type="button" className="her-button her-button--primary" disabled={busy} onClick={() => { onStart(); void voice.start(); }}>Start talking</button>
            <button type="button" className="her-button" disabled={busy} onClick={onStart}>Type instead</button>
          </>
        ) : <button type="button" className="her-button her-button--primary" disabled={busy} onClick={onStart}>Start</button>}
      </div>
      {voice.available && voice.locality ? <p className="her-footnote">{voicePrivacyLine(voice.locality)}</p> : null}
    </div>
  );
}

interface HerBodyProps {
  phase: ReturnType<typeof useHerOnboarding>["phase"];
  emptyDone: BrainOnboardingSummary | null;
  extraStep: ComponentType<{ onDone(): void }> | undefined;
  her: ReturnType<typeof useHerOnboarding>;
  client: OnboardingClient;
  voice: ReturnType<typeof useHerVoice>;
  onClose(): void;
  onAsk(): void;
  onAfterSuggestions(): void;
  onFinishEmpty(): void;
  onExtraDone(): void;
  onSeeSuggestionsAgain(): void;
}

/** One view per state, in priority order. */
function HerBody({ phase, emptyDone, extraStep: ExtraStep, her, client, voice, onClose, onAsk, onAfterSuggestions, onFinishEmpty, onExtraDone, onSeeSuggestionsAgain }: HerBodyProps) {
  if (phase.kind === "loading") return <p className="her-subtitle" aria-busy="true">Waking up your Brain…</p>;
  if (phase.kind === "error") return <p className="her-error" role="alert">{phase.message}</p>;
  if (phase.kind === "summary") return (
    <section className="her-stage" aria-label="Setup summary">
      {phase.failed ? <>
        <p className="her-error" role="alert">Couldn't load your setup summary.</p>
        <button type="button" className="her-button" disabled={her.busy} onClick={() => { void her.finish(); }}>Retry</button>
      </> : <p className="her-subtitle" role="status">Loading your setup summary…</p>}
    </section>
  );
  if (phase.kind === "done") return <DoneView summary={phase.summary} onClose={onClose} onAsk={onAsk} onSeeSuggestions={onClose} />;
  if (emptyDone) return <DoneView summary={emptyDone} onClose={onClose} onStartUsingMatrix={onFinishEmpty} onAsk={onAsk} onSeeSuggestions={onSeeSuggestionsAgain} />;
  if (ExtraStep) return <ExtraStep onDone={onExtraDone} />;
  const session = phase.session;
  if (session.stage === "hello") return <HelloView busy={her.busy} onStart={her.begin} voice={voice} />;
  if (session.stage === "suggestions") return <SuggestionsView client={client} onContinue={onAfterSuggestions} onBack={her.toLearned} />;
  if (session.stage === "learned") return <LearnedView client={client} session={session} busy={her.busy} onNoted={her.updateNoted} onConfirm={her.confirmLearned} onBack={her.backToLife} />;
  return (
    <LifeInterview session={session} busy={her.busy} onAnswer={her.answer} onNoted={her.updateNoted}
      onDone={() => { void voice.stop(); her.toLearned(); }}
      voice={voice.available ? { talking: voice.talking, caption: voice.caption, error: voice.error?.message ?? null, onStart: () => void voice.start(), onStop: () => void voice.stop() } : null} />
  );
}
