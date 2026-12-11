import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Brain } from "lucide-react";
import type { BrainOnboardingSummary, BrainPrivacyFacts } from "@matrix-os/contracts/brain";
import type { BrainFetch } from "../brain/brain-client.js";
import { PrivacyView } from "../brain/PrivacyView.js";
import { createSourcesClient, type BrainSourcesClient } from "../brain/sources/sources-client.js";
import { SourcesPanel } from "../brain/sources/SourcesPanel.js";
import { PickSources, SourceAnalysis } from "./SourceStages.js";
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
import rabbitThinking from "./assets/rabbit-thinking.png";
import "./her.css";

export interface HerOnboardingProps {
  /** The same host transport the Brain surface uses. */
  fetch?: BrainFetch;
  /** Tests pass a client directly. */
  client?: OnboardingClient;
  sourcesClient?: BrainSourcesClient;
  onPrivacy?(): void;
  loadPrivacy?(): Promise<BrainPrivacyFacts>;
  pauseControl?: ReactNode;
  sourcesPaused?: boolean;
  changingPause?: boolean;
  onPause?(): void;
  onResume?(): void;
  /** Leaves onboarding; an unfinished session resumes next time at its stage. */
  onClose(): void;
  /** Opens Ask in the Brain surface. */
  onAsk(): void;
}

const VISIBLE_STAGES = ["hello", "life", "sources", "analysing", "learned", "suggestions", "done"] as const;
type PrivacyPane = { kind: "facts" } | { kind: "sources"; returnTo: "facts" | "pause" } | null;
type PrivacyFocus = "heading" | "privacy" | "storage" | "manage";

/**
 * "Meet your brain" (Figma C1, C2, C6, C8; typed path). Voice joins when WS-14's voice session exists,
 * The sources client adds C3 and C4. A stored source stage resumes even when its connector is unavailable.
 */
export function HerOnboarding({ fetch, client: injected, sourcesClient, onClose, onAsk, onPrivacy, loadPrivacy, pauseControl, sourcesPaused, changingPause, onPause, onResume }: HerOnboardingProps) {
  const client = useMemo(() => injected ?? createOnboardingClient(fetch!), [injected, fetch]);
  const sources = useMemo(() => sourcesClient ?? (fetch ? createSourcesClient(fetch) : undefined), [sourcesClient, fetch]);
  const her = useHerOnboarding(client);
  const completionHost = useHerCompletionHost();
  const [origin] = useState(() => ({ client, completionHost }));
  const ownsFlow = origin.client === client && origin.completionHost?.scope === completionHost?.scope;
  const voice = useHerVoice(client, her.refresh);
  const extraSteps = useSyncExternalStore(onboardingSteps.subscribe, onboardingSteps.list, onboardingSteps.list);
  const [extraIndex, setExtraIndex] = useState<number | null>(null);
  const [emptyDone, setEmptyDone] = useState<BrainOnboardingSummary | null>(null);
  const [privacy, setPrivacy] = useState<PrivacyPane>(null);
  const nextFocus = useRef<PrivacyFocus | null>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const privacyTrigger = useRef<HTMLButtonElement>(null);
  const storageTrigger = useRef<HTMLButtonElement>(null);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = nextFocus.current;
    if (!target) return;
    nextFocus.current = null;
    const controls = { privacy: privacyTrigger, storage: storageTrigger, manage: manageTrigger };
    const element = target === "heading" ? bodyRef.current?.querySelector("h1") : controls[target].current;
    element?.focus();
  }, [privacy]);

  const navigatePrivacy = (next: PrivacyPane, focus: PrivacyFocus) => {
    nextFocus.current = focus;
    setPrivacy(next);
  };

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
  const sourceStage = stage === "sources" || stage === "analysing";
  const reviewStage = stage === "learned" || stage === "suggestions";
  const stages = sources || sourceStage ? VISIBLE_STAGES : VISIBLE_STAGES.filter(entry => entry !== "sources" && entry !== "analysing");
  const steps = [...stages.slice(0, -1), ...extraSteps.map(step => `extra:${step.id}`), "done"];
  const extraStep = extraIndex === null ? undefined : extraSteps[extraIndex];
  const currentStep = stage === "suggestions" && extraStep ? `extra:${extraStep.id}` : stage;
  const progress = Math.max(0, steps.indexOf(currentStep));

  const afterSuggestions = async () => {
    const counts = (await client.suggestions()).counts;
    if (counts.accepted === 0) {
      // Nothing accepted: say so and keep the suggestions one click away (O-7).
      setEmptyDone({ apps: [], notes: 0, noted: session?.noted.length ?? 0, people: 0 });
      return;
    }
    if (extraSteps.length > 0) setExtraIndex(0);
    else await her.finish();
  };
  const ExtraStep = extraStep?.component;
  const showPrivacy = loadPrivacy ? () => navigatePrivacy({ kind: "facts" }, "heading") : onPrivacy;
  const paused = sourceStage && sourcesPaused === true;

  const finishEmpty = async () => {
    if (!(await her.finish())) return;
    if (origin.completionHost && !origin.completionHost.isCurrent()) return;
    origin.completionHost?.showDesktop();
    onClose();
  };

  if (origin.completionHost && (!ownsFlow || persistedSummary)) return null;

  const onboarding = (
    <HerBody phase={phase} emptyDone={emptyDone} extraStep={ExtraStep} her={her} client={client} sources={sources} voice={voice}
      onClose={onClose} onAsk={onAsk} onAfterSuggestions={afterSuggestions}
      onFinishEmpty={() => { void finishEmpty(); }}
      onExtraDone={() => (extraIndex! + 1 < extraSteps.length ? setExtraIndex(extraIndex! + 1) : her.finish())}
      onSeeSuggestionsAgain={() => setEmptyDone(null)} />
  );
  const body = privacy?.kind === "facts" && loadPrivacy ? (
    <div className="her-stage her-stage--privacy">
      <PrivacyView loadFacts={loadPrivacy} layout="flow" />
      <div className="her-footer">
        <button type="button" className="her-button her-button--primary" onClick={() => navigatePrivacy(null, "privacy")}>Got it</button>
        {sources && <button type="button" ref={storageTrigger} className="her-button" onClick={() => navigatePrivacy({ kind: "sources", returnTo: "facts" }, "heading")}>See what’s stored</button>}
      </div>
    </div>
  ) : privacy?.kind === "sources" && sources ? (
    <section className="her-stage her-stage--source-review" aria-label="Connected sources">
      <h1 className="her-title" tabIndex={-1}>Connected sources</h1>
      <SourcesPanel client={sources} onPause={paused || !onPause ? undefined : () => { setPrivacy(null); onPause(); }} />
      <button type="button" className="her-button" onClick={() => {
        if (privacy.returnTo === "facts") navigatePrivacy({ kind: "facts" }, "storage");
        else navigatePrivacy(null, "manage");
      }}>Back</button>
    </section>
  ) : paused ? (
    <section className="her-stage her-stage--paused" aria-label="Paused">
      <div className="her-paused-avatar" aria-hidden="true"><img src={rabbitThinking} alt="" /></div>
      <h1 className="her-title">Paused</h1>
      <p className="her-subtitle">Background learning is paused. Your notes stay on this computer.</p>
      <div className="her-footer">
        {onResume && <button type="button" className="her-button her-button--primary" disabled={changingPause} onClick={onResume}>Resume</button>}
        <button type="button" className="her-button" onClick={onClose}>Stop and keep what you learned</button>
        {sources && <button type="button" ref={manageTrigger} className="her-button her-button--ghost" onClick={() => navigatePrivacy({ kind: "sources", returnTo: "pause" }, "heading")}>Manage sources</button>}
      </div>
    </section>
  ) : onboarding;

  return (
    <div className={"her-root ph-no-capture" + (sourceStage ? " her-root--sources" : "") + (reviewStage || stage === "done" ? " her-root--review" : "") + (stage === "done" ? " her-root--complete" : "")} role="region" aria-label="Meet your brain">
      <header className="her-topbar">
        <span className="her-brand">Matrix</span>
        <ol className="her-progress" aria-label={`Step ${progress + 1} of ${steps.length}`}>
          {steps.map((entry, index) => <li key={entry} className={index <= progress ? "is-done" : ""} aria-current={index === progress ? "step" : undefined} />)}
        </ol>
        <span className="her-topbar__end">
          {voice.talking && voice.locality ? <span className={`her-pill${voice.locality === "on_device" ? " her-pill--local" : ""}`}>{voiceProcessingBadge(voice.locality)}</span> : null}
          {paused ? <span className="her-pill her-pill--paused">Learning paused</span>
            : sourceStage && showPrivacy ? <button type="button" ref={privacyTrigger} className="her-pill her-pill--local" onClick={showPrivacy}>Processing on your computer</button>
            : sourceStage ? <span className="her-pill her-pill--local">Processing on your computer</span> : session && !voice.talking ? (
            session.notedBy.kind === "local_rules"
              ? <span className="her-pill her-pill--local">Processing on your computer</span>
              : <span className="her-pill">Noting with {session.notedBy.label}</span>
          ) : null}
          {sourceStage && pauseControl}
          <button type="button" className="her-button her-button--ghost" onClick={() => { void voice.stop(); onClose(); }}>{stage === "done" || sourceStage ? "Close" : "Not now"}</button>
        </span>
      </header>
      {her.notice ? <p className="her-notice" role="status">{her.notice}</p> : null}
      {her.notesPending && <div className="her-notice" role="status">Some person notes still need to be saved.{" "}
        <button type="button" className="her-button" disabled={her.busy} onClick={() => void her.retryPersonNotes()}>Try again</button>
      </div>}
      <main ref={bodyRef} className="her-body">{body}</main>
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
  sources?: BrainSourcesClient;
  voice: ReturnType<typeof useHerVoice>;
  onClose(): void;
  onAsk(): void;
  onAfterSuggestions(): Promise<void>;
  onFinishEmpty(): void;
  onExtraDone(): void;
  onSeeSuggestionsAgain(): void;
}

/** One view per state, in priority order. */
function HerBody({ phase, emptyDone, extraStep: ExtraStep, her, client, sources, voice, onClose, onAsk, onAfterSuggestions, onFinishEmpty, onExtraDone, onSeeSuggestionsAgain }: HerBodyProps) {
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
  if (session.stage === "sources") return <PickSources client={sources} disabled={her.busy} onContinue={her.toAnalysis} onSkip={her.toLearned} />;
  if (session.stage === "analysing") return <SourceAnalysis client={client} busy={her.busy} onReview={her.toLearned} />;
  if (session.stage === "suggestions") return <SuggestionsView client={client} onContinue={onAfterSuggestions} onBack={her.toLearned} />;
  if (session.stage === "learned") return <LearnedView client={client} session={session} busy={her.busy} onNoted={her.updateNoted} onConfirm={her.confirmLearned} onBack={her.backToLife} />;
  return (
    <LifeInterview session={session} busy={her.busy} onAnswer={her.answer} onNoted={her.updateNoted}
      onDone={() => { void voice.stop(); if (sources) void her.toSources(); else void her.toLearned(); }}
      voice={voice.available ? { talking: voice.talking, caption: voice.caption, error: voice.error?.message ?? null, onStart: () => void voice.start(), onStop: () => void voice.stop() } : null} />
  );
}
