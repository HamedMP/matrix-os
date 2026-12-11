import { useCallback, useId, useState, type KeyboardEvent } from "react";
import { DEFAULT_RABBIT_SLIDERS, HATCH_STEPS, compileRabbitInstructions, type HatchCommitResponse, type HatchDraftPayload, type HatchStep } from "@matrix-os/contracts/rabbits";
import type { RabbitsClient } from "../rabbits-client.js";
import { useHatchDraft, type HatchDraftSource } from "../use-hatch-draft.js";
import { EggAnimation } from "./EggAnimation.js";
import { prefersReducedMotion } from "./motion.js";
import { LivePreviewCard } from "./LivePreviewCard.js";
import { EnvironmentStep, HATCH_AUTONOMY_STEPS, PersonalityStep, PurposeStep, SkillsStep } from "./hatch-steps.js";
import { characterPreview } from "../rabbit-format.js";
import { hatchSettings } from "../hatch-draft-edits.js";

const STEP_LABEL: Record<HatchStep, string> = { purpose: "Purpose", personality: "Personality", skills: "Skills", environment: "Environment", hatch: "Hatch" };

function HatchReview({ payload }: { payload: HatchDraftPayload }) {
  const heading = useId();
  const { autonomy, budget, email, slack } = hatchSettings(payload);
  return <section className="matrix-hatch-step" aria-labelledby={heading}>
    <h2 id={heading}>Ready to hatch</h2>
    <dl className="matrix-rabbit-inventory">
      <div><dt>Autonomy</dt><dd>{HATCH_AUTONOMY_STEPS.find((step) => step.value === autonomy)?.label}</dd></div>
      <div><dt>Daily budget</dt><dd>{budget === null ? "No daily limit" : `$${(budget / 1_000_000).toFixed(2)}`}</dd></div>
      {email ? <div><dt>Work email</dt><dd>{email}</dd></div> : null}
      {slack ? <div><dt>Slack</dt><dd>{slack}</dd></div> : null}
    </dl>
  </section>;
}

function StepBody({ hatch }: { hatch: ReturnType<typeof useHatchDraft> }) {
  const { step, payload, update, work } = hatch;
  switch (step) {
    case "purpose": return <PurposeStep payload={payload} update={update} />;
    case "personality": return <PersonalityStep payload={payload} update={update} />;
    case "skills": return <SkillsStep payload={payload} update={update} />;
    case "environment": return <EnvironmentStep payload={payload} update={update} work={work} />;
    case "hatch": return <HatchReview payload={payload} />;
    default: {
      const unreachable: never = step;
      return unreachable;
    }
  }
}

/** Advanced (R.12): model, prompt, tools, workflow; collapsed by default and rendered only when open. */
function AdvancedPanel({ payload }: { payload: HatchDraftPayload }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="matrix-hatch-advanced" open={open} onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary>Advanced <span>model, prompt, tools, workflow</span><span className="matrix-hatch-advanced-hint">Hidden by default</span></summary>
      {open ? <div className="matrix-hatch-advanced-body">
        <p className="matrix-rabbit-caption">Model: Matrix AI (managed). Tools come from its grants, never from traits.</p>
        <pre aria-label="Compiled instructions">{characterPreview(compileRabbitInstructions({
          name: payload.name?.trim() || "Your rabbit", career: payload.career || "Assistant", purpose: payload.purpose ?? "",
          aspirations: payload.aspirations ?? [], traitChips: payload.traitChips ?? [], sliders: payload.sliders ?? DEFAULT_RABBIT_SLIDERS,
        }))}</pre>
      </div> : null}
    </details>
  );
}

/** The resumed-draft notices: a claimed draft can only be finished; an unfinished one can be started over. */
function DraftNotice({ claimed, resumed, hatching, onFinish, onStartOver }: {
  claimed: boolean; resumed: boolean; hatching: boolean; onFinish: () => void; onStartOver?: () => void;
}) {
  if (claimed) {
    return (
      <p className="matrix-hatch-resumed" role="status">
        This rabbit was already hatching when Hatch closed. Finish hatching to get the same rabbit.{" "}
        <button type="button" className="matrix-rabbits-primary" onClick={onFinish} disabled={hatching}>{hatching ? "Hatching…" : "Finish hatching"}</button>
      </p>
    );
  }
  if (!resumed) return null;
  return (
    <p className="matrix-hatch-resumed" role="status">
      Picked up your unfinished rabbit. {onStartOver ? <button type="button" className="matrix-rabbit-back" onClick={onStartOver} disabled={hatching}>Start over</button> : null}
    </p>
  );
}

type HatchFlowProps = HatchDraftSource & {
  client: RabbitsClient;
  onHatched: (result: HatchCommitResponse) => void;
  onCancel: () => void;
};

/** R.3–R.5c Hatch: create from a template or open an authenticated draft from the same computer. */
export function HatchFlow(props: HatchFlowProps) {
  if (props.draftId === undefined) return <HatchEditor {...props} />;
  return <PinnedHatchFlow key={props.draftId} {...props} />;
}

function PinnedHatchFlow(props: HatchFlowProps) {
  // Keep the first authenticated binding for this draft. A new client must open its own flow.
  const [boundClient] = useState(() => props.client);
  if (props.client !== boundClient) return <div className="matrix-rabbits-stale" role="status">
    Open this draft on the computer where it was loaded.
    <button type="button" className="matrix-rabbit-back" onClick={props.onCancel}>Close</button>
  </div>;
  return <HatchEditor {...props} />;
}

function HatchEditor(props: HatchFlowProps) {
  const { client, onHatched, onCancel, draftId } = props;
  const hatch = useHatchDraft(client, props);
  const [egg, setEgg] = useState<HatchCommitResponse | null>(null);
  const index = HATCH_STEPS.indexOf(hatch.step);
  const workBlocksNext = hatch.step === "environment" && hatch.work.invalid;
  const back = () => { if (index > 0) hatch.go(HATCH_STEPS[index - 1]!); };
  const next = () => { if (index < HATCH_STEPS.length - 1) hatch.go(HATCH_STEPS[index + 1]!); };
  const commit = async () => {
    const result = await hatch.hatch();
    if (result) setEgg(result);
  };
  const finish = useCallback(() => { if (egg) onHatched(egg); }, [egg, onHatched]);
  // FR-38: ⌘↵ forward (or hatch on the last step), ⌘[ back.
  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key === "Enter") { event.preventDefault(); if (hatch.step === "hatch") void commit(); else next(); }
    if (event.key === "[") { event.preventDefault(); back(); }
  };

  return (
    <div className="matrix-hatch" onKeyDown={onKeyDown}>
      <nav className="matrix-hatch-stepper" aria-label="Hatch steps">
        <ol>
          {HATCH_STEPS.map((step, position) => (
            <li key={step}>
              <button type="button" aria-current={step === hatch.step ? "step" : undefined} onClick={() => hatch.go(step)}
                disabled={!hatch.ready || hatch.hatching || hatch.claimed || hatch.hasConflict || (step === "hatch" && hatch.work.invalid)}>
                <span className="matrix-hatch-step-number">{position + 1}</span>{STEP_LABEL[step]}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="matrix-rabbit-back" onClick={onCancel}>Close</button>
      </nav>
      <div className="matrix-hatch-body">
        <div className="matrix-hatch-main">
          <DraftNotice claimed={hatch.claimed} resumed={hatch.resumed} hatching={hatch.hatching}
            onFinish={() => void commit()} onStartOver={draftId === undefined ? () => void hatch.startOver() : undefined} />
          <fieldset className="matrix-hatch-fields" disabled={!hatch.ready || hatch.hatching || hatch.claimed || hatch.hasConflict}>
            <StepBody hatch={hatch} />
          </fieldset>
          {hatch.hasConflict ? <div className="matrix-rabbits-stale" role="alert">
            These fields changed in another window. Choose which edits to keep.
            <button type="button" onClick={() => hatch.resolveConflict("mine")}>Use mine</button>
            <button type="button" onClick={() => hatch.resolveConflict("theirs")}>Use theirs</button>
          </div> : hatch.error ? (
            <div className="matrix-rabbits-stale" role="alert">
              {hatch.error}
              {hatch.resumeChoices.map((choice) => (
                <button key={choice.draftId} type="button" className="matrix-rabbit-back" onClick={() => hatch.resumeDraft(choice)}>
                  Resume {choice.payload.name || choice.payload.purpose || `untitled ${choice.source} rabbit`}
                </button>
              ))}
              {!hatch.ready && !hatch.resumeChoices.length ? <button type="button" className="matrix-rabbit-back" onClick={hatch.retryStart}>Try again</button> : null}
            </div>
          ) : null}
          <AdvancedPanel payload={hatch.payload} />
          <footer className="matrix-hatch-footer">
            <button type="button" onClick={back} disabled={index === 0 || hatch.hatching || hatch.claimed || hatch.hasConflict}>Back</button>
            {hatch.step === "hatch"
              ? <button type="button" className="matrix-rabbits-primary" onClick={() => void commit()} disabled={!hatch.ready || hatch.hatching || hatch.hasConflict}>{hatch.hatching ? "Hatching…" : "Hatch"}</button>
              : <button type="button" className="matrix-rabbits-primary" onClick={next} disabled={!hatch.ready || hatch.claimed || hatch.hasConflict || workBlocksNext}>Next</button>}
          </footer>
        </div>
        <LivePreviewCard payload={hatch.payload} stepLabel={STEP_LABEL[hatch.step]} />
      </div>
      {egg || hatch.hatching ? <EggAnimation onDone={finish} reducedMotion={prefersReducedMotion()} pending={!egg} /> : null}
    </div>
  );
}
