import { useState } from "react";
import { Check, CheckCheck, GitBranch, GraduationCap, Monitor, Trophy, X, XCircle } from "lucide-react";
import type { AcademyClient, AcademyWorkshopClient } from "@matrix-os/client";
import type { CheckResult, ExerciseRun, Lesson, WorkshopSeatBanner } from "@matrix-os/contracts/academy";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { RabbitAvatar } from "../rabbits/RabbitAvatar.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

const STEPS = ["Read", "Try it", "Check", "Quiz"] as const;

function stepTone(index: number, passed: boolean): PillTone {
  const current = passed ? 3 : 2;
  if (index < current) return "done";
  return index === current ? "info" : "neutral";
}

function minutesLeft(endsAt: string, now: Date): string {
  const seconds = Math.max(0, Math.round((new Date(endsAt).getTime() - now.getTime()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
}

/** 86.14: the live workshop strip above the lesson on a participant's seat. */
function SeatBanner({ client, banner: initial, now }: { client: AcademyWorkshopClient; banner: WorkshopSeatBanner; now: Date }) {
  const [banner, setBanner] = useState(initial);
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    setBusy(true);
    client.raiseHand({ workshopId: banner.workshopId, raised: !banner.handRaised }).then(setBanner, (cause: unknown) => {
      console.warn("[academy] raise hand failed", cause instanceof Error ? cause.name : "UnknownError");
    }).finally(() => setBusy(false));
  };
  return (
    <div className="ac-live" data-testid="seat-banner">
      <div className="ac-row"><Pill tone="failed">● Live</Pill><span className="ac-strong ac-grow">{banner.title} · {banner.facilitator}</span><span className="sx-mono">{minutesLeft(banner.endsAt, now)}</span></div>
      <div className="ac-row">
        <Trophy aria-hidden size={14} className="ac-ok" />
        <span className="ac-grow">{banner.rank ? `#${banner.rank} · ` : ""}{banner.points} pts · {banner.nickname}</span>
        <Button tone="studio" variant="secondary" size="sm" aria-pressed={banner.handRaised} disabled={busy} onClick={toggle}>{banner.handRaised ? "Lower hand" : "Raise hand"}</Button>
      </div>
      <span className="sx-meta">Seat {banner.seat} · resets after session. Export to keep.</span>
    </div>
  );
}

function CheckBanner({ check, onKeep, onNext, onRetry, busy }: { check: CheckResult; onKeep: () => void; onNext: () => void; onRetry: () => void; busy: boolean }) {
  if (check.status === "passed") {
    return (
      <div className="ac-pass" role="status">
        <CheckCheck aria-hidden size={16} />
        <div className="ac-col ac-grow">
          <span className="ac-strong">Check passed · +{check.points} points</span>
          <span className="sx-meta ac-ok">{check.criteria.map((item) => `${item} ✓`).join(" ")}</span>
        </div>
        <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={onKeep}>Keep changes</Button>
        <Button tone="studio" size="sm" onClick={onNext}>Next lesson</Button>
      </div>
    );
  }
  if (check.status === "failed") {
    return (
      <div className="ac-fail" role="status">
        <XCircle aria-hidden size={16} />
        <div className="ac-col ac-grow"><span className="ac-strong">Not yet</span><span className="sx-meta ac-bad">{check.failedCriteria.join(" · ")}</span></div>
      </div>
    );
  }
  return (
    <div className="sx-banner" role="status">
      <span className="ac-grow">Check couldn&apos;t run. No points lost.</span>
      <Button tone="studio" variant="ghost" size="sm" onClick={onRetry}>Retry check</Button>
    </div>
  );
}

export interface LessonRunPanelProps {
  client: AcademyClient;
  run: ExerciseRun;
  onDone: () => void;
  computerName?: string;
  workshopClient?: AcademyWorkshopClient | null;
  now?: () => Date;
}

/** Lesson running (Figma 86.4, and 86.14 on a workshop seat): the lesson panel beside the exercise worktree. */
export function LessonRunPanel({ client, run, onDone, computerName = "Main computer", workshopClient = null, now = () => new Date() }: LessonRunPanelProps) {
  const detail = useSectionResource((signal) => client.tracks.get({ trackId: run.trackId }, { signal }), `run-track:${run.trackId}`);
  const seat = useSectionResource((signal) => (workshopClient ? workshopClient.seat({ signal }) : Promise.resolve(null)), `seat:${workshopClient ? "on" : "off"}`);
  const [check, setCheck] = useState<CheckResult | null>(run.lastCheck);
  const [busy, setBusy] = useState(false);
  const [hints, setHints] = useState(0);

  if (!detail.data) return detail.status === "error" ? <SectionError title="Lesson unavailable" onRetry={detail.reload} /> : <SectionLoading slow={detail.slow} label="Loading lesson" />;
  const lessons = detail.data.lessons;
  const index = lessons.findIndex((entry) => entry.id === run.lessonId);
  const lesson: Lesson | undefined = lessons[index];
  if (!lesson) return <SectionError title="Lesson unavailable" onRetry={detail.reload} />;
  const passed = check?.status === "passed";

  const runCheck = () => {
    setBusy(true);
    client.runs.check({ runId: run.id }).then(setCheck, (cause: unknown) => {
      console.warn("[academy] check failed", cause instanceof Error ? cause.name : "UnknownError");
      setCheck({ status: "couldnt_run" });
    }).finally(() => setBusy(false));
  };
  const keep = () => {
    setBusy(true);
    client.runs.keep({ runId: run.id }).then(onDone, (cause: unknown) => {
      console.warn("[academy] keep failed", cause instanceof Error ? cause.name : "UnknownError");
      setBusy(false);
    });
  };
  const discard = () => {
    setBusy(true);
    client.runs.discard({ runId: run.id }).then(onDone, (cause: unknown) => {
      console.warn("[academy] discard failed", cause instanceof Error ? cause.name : "UnknownError");
      setBusy(false);
    });
  };

  return (
    <section className="ac-run" aria-label="Lesson running" data-testid="lesson-run">
      <div className="ac-run-panel">
        {seat.data && workshopClient ? <SeatBanner client={workshopClient} banner={seat.data} now={now()} /> : null}
        <div className="ac-row sx-meta">
          <GraduationCap aria-hidden size={14} />
          <span className="ac-grow">{detail.data.track.title} · Lesson {index + 1} of {lessons.length}</span>
          <button type="button" className="sx-info" aria-label="Close lesson" onClick={onDone}><X aria-hidden /></button>
        </div>
        <h2 className="ac-h2">{lesson.title}</h2>
        <div className="ac-steps">{STEPS.map((step, stepIndex) => <Pill key={step} tone={stepTone(stepIndex, passed)}>{stepIndex + 1} {step}</Pill>)}</div>
        {lesson.body ? <p style={{ margin: 0 }}>{lesson.body}</p> : null}
        {lesson.keyIdea ? <div className="ac-quiet ac-col"><span className="sx-stat-label">Key idea</span><span>{lesson.keyIdea}</span></div> : null}
        <div className="sx-card ac-card-task">
          <span className="sx-stat-label">Your task</span>
          <span>{lesson.task ?? lesson.summary}</span>
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" disabled={busy} onClick={runCheck}><Check aria-hidden />{check?.status === "couldnt_run" ? "Retry check" : "Run check"}</Button>
            {lesson.hints.length > 0 ? (
              <Button tone="studio" variant="ghost" size="sm" disabled={hints >= lesson.hints.length} onClick={() => setHints((count) => count + 1)}>Hint ({lesson.hints.length - hints})</Button>
            ) : null}
          </div>
          {lesson.hints.slice(0, hints).map((hint) => <span key={hint} className="sx-meta">{hint}</span>)}
        </div>
        <span className="sx-meta ac-faint">{lesson.mins} min · +{lesson.points} pts · saves locally</span>
      </div>
      <div className="ac-run-stage">
        <div className="ac-run-head">
          <GitBranch aria-hidden size={14} />
          <span className="ac-grow">{run.project ?? "sample repo"} · worktree {run.branch}</span>
          <span className="st-machine-chip"><Monitor aria-hidden size={12} />{computerName}</span>
          <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={discard}>Discard</Button>
        </div>
        <span className="sx-meta">Your agent works in <span className="sx-mono">{run.worktree}</span>. Your real checkout stays untouched.</span>
        {check ? <CheckBanner check={check} busy={busy} onKeep={keep} onNext={onDone} onRetry={runCheck} /> : null}
        {check?.status === "passed" && check.tutorNote ? (
          <div className="sx-card ac-row" style={{ maxWidth: 520 }}>
            <RabbitAvatar look={MATRIX_RABBIT_LOOK} size={32} surface="light" />
            <span>{check.tutorNote}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
