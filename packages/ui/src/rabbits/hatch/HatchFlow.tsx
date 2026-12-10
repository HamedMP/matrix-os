import { useCallback, useContext, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { DEFAULT_RABBIT_SLIDERS, HATCH_STEPS, compileRabbitInstructions, type HatchCommitResponse, type HatchDraftPayload, type HatchStep, type RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import type { RabbitsClient } from "../rabbits-client.js";
import { useHatchDraft } from "../use-hatch-draft.js";
import { Button } from "../../Button.js";
import { HowToHatch } from "../HowToHatch.js";
import { RabbitStudioPresentation } from "../studio-rabbit-navigation.js";
import { EggAnimation } from "./EggAnimation.js";
import { prefersReducedMotion } from "./motion.js";
import { LivePreviewCard } from "./LivePreviewCard.js";
import { EnvironmentStep, HATCH_AUTONOMY_STEPS, PersonalityStep, PurposeStep, SkillsStep } from "./hatch-steps.js";
import { characterPreview } from "../rabbit-format.js";
import { hatchSettings } from "../hatch-draft-edits.js";
import { formatReportsTo, formatWorkHours, useReportsToRabbits, type ReportsToRabbit } from "../work-schedule-fields.js";

const STEP_LABEL: Record<HatchStep, string> = { purpose: "Purpose", personality: "Personality", skills: "Skills", environment: "Environment", hatch: "Hatch" };

function HatchReview({ payload, rabbits }: { payload: HatchDraftPayload; rabbits: readonly ReportsToRabbit[] }) {
  const heading = useId();
  const { autonomy, budget, email, slack, workHours, reportsTo } = hatchSettings(payload);
  return <section className="matrix-hatch-step" aria-labelledby={heading}>
    <h2 id={heading}>Ready to hatch</h2>
    <dl className="matrix-rabbit-inventory">
      <div><dt>Autonomy</dt><dd>{HATCH_AUTONOMY_STEPS.find((step) => step.value === autonomy)?.label}</dd></div>
      <div><dt>Daily budget</dt><dd>{budget === null ? "No daily limit" : `$${(budget / 1_000_000).toFixed(2)}`}</dd></div>
      <div><dt>Works</dt><dd>{formatWorkHours(workHours)}</dd></div>
      <div><dt>Reports to</dt><dd>{formatReportsTo(reportsTo, rabbits)}</dd></div>
      {email ? <div><dt>Work email</dt><dd>{email}</dd></div> : null}
      {slack ? <div><dt>Slack</dt><dd>{slack}</dd></div> : null}
    </dl>
  </section>;
}

/** A draft named by its name, else a bounded purpose, else "Untitled rabbit" (UI review P2-3). */
function draftLabel(choice: { payload: HatchDraftPayload }): string {
  const text = choice.payload.name?.trim() || choice.payload.purpose?.trim();
  if (!text) return "Untitled rabbit";
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

function StepBody({ hatch, rabbits, templateShortcuts }: {
  hatch: ReturnType<typeof useHatchDraft>;
  rabbits: readonly ReportsToRabbit[];
  templateShortcuts: ReactNode;
}) {
  const { step, payload, update, work } = hatch;
  switch (step) {
    case "purpose": return <PurposeStep payload={payload} update={update}>{templateShortcuts}</PurposeStep>;
    case "personality": return <PersonalityStep payload={payload} update={update} />;
    case "skills": return <SkillsStep payload={payload} update={update} />;
    case "environment": return <EnvironmentStep payload={payload} update={update} work={work} rabbits={rabbits} />;
    case "hatch": return <HatchReview payload={payload} rabbits={rabbits} />;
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
  claimed: boolean; resumed: boolean; hatching: boolean; onFinish: () => void; onStartOver: () => void;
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
      Picked up your unfinished rabbit. <button type="button" className="matrix-rabbit-back" onClick={onStartOver} disabled={hatching}>Start over</button>
    </p>
  );
}

/** R.3–R.5c Hatch: five steps, a live preview, Advanced collapsed, then the hatch moment. */
export function HatchFlow({ client, onHatched, onCancel, templateId, templates = [], onPickTemplate }: {
  client: RabbitsClient;
  /** Start from a server-owned template (34.1). */
  templateId?: string;
  templates?: readonly RabbitTemplateSummary[];
  onPickTemplate?: (templateId: string) => void;
  onHatched: (result: HatchCommitResponse) => void;
  onCancel: () => void;
}) {
  const hatch = useHatchDraft(client, templateId ? { templateId } : {});
  const studio = useContext(RabbitStudioPresentation);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const [switchingTemplate, setSwitchingTemplate] = useState(false);
  const rabbits = useReportsToRabbits(client);
  const [egg, setEgg] = useState<HatchCommitResponse | null>(null);
  const index = HATCH_STEPS.indexOf(hatch.step);
  const activeTemplate = templates.find((template) => template.templateId === hatch.templateId);
  const shortcuts = [
    { id: "support-replies", label: "Support replies" },
    { id: "recruiter", label: "Recruiter" },
    { id: "ci-failure-triage", label: "CI medic" },
  ].filter(({ id }) => templates.some((template) => template.templateId === id));
  const chooseTemplate = async (id: string) => {
    setSwitchingTemplate(true);
    try {
      if (await hatch.saveBeforeLeaving()) onPickTemplate?.(id);
    } finally {
      setSwitchingTemplate(false);
    }
  };
  const templateShortcuts = !hatch.templateId && onPickTemplate && shortcuts.length > 0 ? (
    <div className="matrix-hatch-template-shortcuts">
      <span>or start from a template</span>
      {shortcuts.map(({ id, label }) => (
        <Button key={id} type="button" size="sm" variant="secondary" tone={studio ? "studio" : undefined}
          disabled={hatch.work.invalid} onClick={() => void chooseTemplate(id)}>{label}</Button>
      ))}
    </div>
  ) : null;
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
    if (switchingTemplate || !(event.metaKey || event.ctrlKey)) return;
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
                disabled={!hatch.ready || hatch.hatching || hatch.claimed || hatch.hasConflict || switchingTemplate || (step === "hatch" && hatch.work.invalid)}>
                <span className="matrix-hatch-step-number">{position + 1}</span>{STEP_LABEL[step]}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="matrix-rabbit-back" onClick={onCancel}>Close</button>
      </nav>
      <div className="matrix-hatch-body">
        <div className="matrix-hatch-main">
          <DraftNotice claimed={hatch.claimed} resumed={hatch.resumed} hatching={hatch.hatching || switchingTemplate}
            onFinish={() => void commit()} onStartOver={() => void hatch.startOver()} />
          {hatch.step === "purpose" && hatch.templateId ? (
            <section className="matrix-hatch-step" aria-label="First-task preview">
              <p className="matrix-rabbit-caption">First-task preview is unavailable on this computer.</p>
            </section>
          ) : null}
          <fieldset className="matrix-hatch-fields" disabled={!hatch.ready || hatch.hatching || hatch.claimed || hatch.hasConflict || switchingTemplate}>
            <StepBody hatch={hatch} rabbits={rabbits} templateShortcuts={templateShortcuts} />
          </fieldset>
          {hatch.ready && hatch.step === "purpose" && !hatch.payload.purpose?.trim() ? <HowToHatch /> : null}
          {hatch.hasConflict ? <div className="matrix-rabbits-stale" role="alert">
            These fields changed in another window. Choose which edits to keep.
            <button type="button" onClick={() => hatch.resolveConflict("mine")}>Use mine</button>
            <button type="button" onClick={() => hatch.resolveConflict("theirs")}>Use theirs</button>
          </div> : hatch.error ? (
            <div className="matrix-rabbits-stale" role="alert">
              {hatch.error}
              {hatch.resumeChoices.map((choice) => (
                <span key={choice.draftId} className="matrix-hatch-draft-choice">
                  {confirmDiscard === choice.draftId ? <>
                    <span>Discard {draftLabel(choice)}? This can't be undone.</span>
                    <Button size="sm" variant="secondary" tone={studio ? "studio" : undefined} onClick={() => setConfirmDiscard(null)}>Keep</Button>
                    <Button size="sm" variant="destructive" tone={studio ? "studio" : undefined}
                      onClick={() => { setConfirmDiscard(null); void hatch.discardChoice(choice); }}>Yes, discard</Button>
                  </> : <>
                    <Button size="sm" variant="secondary" tone={studio ? "studio" : undefined} onClick={() => hatch.resumeDraft(choice)}>Resume {draftLabel(choice)}</Button>
                    <Button size="sm" variant="ghost" tone={studio ? "studio" : undefined} onClick={() => setConfirmDiscard(choice.draftId)}>Discard {draftLabel(choice)}</Button>
                  </>}
                </span>
              ))}
              {!hatch.ready && !hatch.resumeChoices.length ? <button type="button" className="matrix-rabbit-back" onClick={hatch.retryStart}>Try again</button> : null}
            </div>
          ) : null}
          <AdvancedPanel payload={hatch.payload} />
          <footer className="matrix-hatch-footer">
            <button type="button" onClick={back} disabled={index === 0 || hatch.hatching || hatch.claimed || hatch.hasConflict || switchingTemplate}>Back</button>
            {hatch.step === "hatch"
              ? <button type="button" className="matrix-rabbits-primary" onClick={() => void commit()} disabled={!hatch.ready || hatch.hatching || hatch.hasConflict}>{hatch.hatching ? "Hatching…" : "Hatch"}</button>
              : <button type="button" className="matrix-rabbits-primary" onClick={next} disabled={!hatch.ready || hatch.claimed || hatch.hasConflict || workBlocksNext || switchingTemplate}>Next</button>}
          </footer>
        </div>
        <LivePreviewCard payload={hatch.payload} stepLabel={STEP_LABEL[hatch.step]} template={activeTemplate} />
      </div>
      {egg || hatch.hatching ? <EggAnimation onDone={finish} reducedMotion={prefersReducedMotion()} pending={!egg} /> : null}
    </div>
  );
}
