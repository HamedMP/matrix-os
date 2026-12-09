import { useState } from "react";
import { ArrowRight, Flame, GraduationCap, Mail } from "lucide-react";
import type { AcademyOrgClient } from "@matrix-os/client";
import { lookFromSeed } from "@matrix-os/contracts/rabbits";
import type { Assignee, AssignmentSummary, EducationPlan } from "@matrix-os/contracts/academy";
import { RabbitAvatar } from "../rabbits/RabbitAvatar.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { shortDate, weekdayDate } from "./format.js";
import { Bar, StackBar, StatTile } from "./parts.js";
import { ACADEMY_TEAMS_URL } from "./team-model.js";

const STATUS: Record<Assignee["status"], { tone: PillTone; label: (person: Assignee) => string }> = {
  finished: { tone: "done", label: (person) => (person.finishedAt ? `Finished ${shortDate(person.finishedAt)}` : "Finished") },
  in_progress: { tone: "info", label: () => "In progress" },
  not_started: { tone: "neutral", label: () => "Not started" },
};

function AssignmentCard({ assignment, client, orgId }: { assignment: AssignmentSummary; client: AcademyOrgClient; orgId: string }) {
  const [nudged, setNudged] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const { counts } = assignment;
  const nudge = () => {
    setBusy(true);
    client.assignments.nudge({ orgId, assignmentId: assignment.id }).then((result) => setNudged(result.nudged), (cause: unknown) => {
      console.warn("[academy] nudge failed", cause instanceof Error ? cause.name : "UnknownError");
    }).finally(() => setBusy(false));
  };
  return (
    <section className="sx-card" aria-label={`${assignment.track.title} assignment`} data-testid="assignment">
      <div className="ac-row">
        <GraduationCap aria-hidden size={16} style={{ color: "var(--studio-status-info)" }} />
        <span className="ac-strong ac-grow ac-row">{assignment.track.title}<ArrowRight aria-hidden size={14} />{assignment.targetLabel}</span>
        {assignment.dueAt ? <Pill tone="needs-you">Due {weekdayDate(assignment.dueAt)}</Pill> : null}
      </div>
      <StackBar label={`${counts.finished} finished, ${counts.inProgress} in progress, ${counts.notStarted} not started`}
        parts={[{ value: counts.finished, tone: "done" }, { value: counts.inProgress, tone: "info" }, { value: counts.notStarted, tone: "idle" }]} />
      <div className="ac-legend">
        <span><span className="ac-dot" data-tone="done" />{counts.finished} finished</span>
        <span><span className="ac-dot" data-tone="info" />{counts.inProgress} in progress</span>
        <span><span className="ac-dot" />{counts.notStarted} not started</span>
      </div>
      <ul className="ac-list" data-divided="true" aria-label="People">
        {assignment.people.map((person) => (
          <li key={person.actorId}>
            <RabbitAvatar look={lookFromSeed(person.actorId)} size={32} surface="light" />
            <div className="ac-col" style={{ width: 200 }}><span>{person.name}</span><span className="sx-meta">{person.group ?? "—"}</span></div>
            <span className="ac-grow"><Pill tone={STATUS[person.status].tone}>{STATUS[person.status].label(person)}</Pill></span>
            <span className="sx-meta">{person.lessonsDone} of {person.lessonCount}</span>
            {person.certificate ? <Pill tone="done">Certificate</Pill> : <span className="sx-meta" style={{ width: 70 }}>—</span>}
          </li>
        ))}
      </ul>
      <div className="ac-row sx-meta">
        {assignment.morePeople > 0 ? <span>+ {assignment.morePeople} more ·</span> : null}
        {nudged !== null
          ? <span role="status">Nudged {nudged} via rabbit</span>
          : <button type="button" className="ac-link" disabled={busy || assignment.nudgeable === 0} onClick={nudge}>Nudge {assignment.nudgeable} via rabbit</button>}
      </div>
    </section>
  );
}

/** Academy › Team › Assigned (Figma 86.11): per-person progress on assigned tracks only, and group ROI. */
export function TeamAssignedBody({ assignments, client, orgId }: { assignments: AssignmentSummary[]; client: AcademyOrgClient; orgId: string }) {
  if (assignments.length === 0) return <EmptyState icon={GraduationCap} title="No assigned tracks" description="Assign a track to a role or team." />;
  const roi = assignments.find((entry) => entry.roi)?.roi ?? null;
  return (
    <div className="ac-split-wide" style={{ gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)" }}>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
        {assignments.map((assignment) => <AssignmentCard key={assignment.id} assignment={assignment} client={client} orgId={orgId} />)}
      </div>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
        {roi ? (
          <section className="sx-card" aria-label="ROI" data-testid="academy-roi">
            <span className="ac-strong">ROI · {roi.finishers} finishers (before/after)</span>
            <div className="ac-grid-2">{roi.metrics.map((metric) => <StatTile key={metric.id} label={metric.label} value={metric.value} detail={metric.detail} />)}</div>
            <span className="sx-meta ac-faint">Estimated 5+ group medians. Not a score.</span>
          </section>
        ) : <div className="sx-card sx-meta">ROI shows once 5 people finish.</div>}
        <div className="ac-callout">
          <span className="ac-strong">Live workshop for your team</span>
          <span>Facilitator-led session + 4-week plan with reporting.</span>
          <div><a className="st-btn" data-variant="secondary" data-size="sm" href={`${ACADEMY_TEAMS_URL}#contact`} target="_blank" rel="noopener noreferrer">Contact us</a></div>
        </div>
      </div>
    </div>
  );
}

const WEEK_STATUS: Record<EducationPlan["rows"][number]["status"], { tone: PillTone; label: string }> = {
  done: { tone: "done", label: "Done" }, in_progress: { tone: "info", label: "In progress" }, not_started: { tone: "neutral", label: "Not started" },
};

/** Academy › Team › Plans (Figma 86.15): a multi-week education plan, milestones and weekly reporting. */
export function TeamPlanBody({ plan }: { plan: EducationPlan | null }) {
  if (!plan) {
    return (
      <EmptyState icon={GraduationCap} title="No education plan yet" description="A custom multi-week curriculum with reporting."
        actions={<a className="st-btn" data-variant="primary" data-size="sm" href={`${ACADEMY_TEAMS_URL}#contact`} target="_blank" rel="noopener noreferrer">Contact us</a>} />
    );
  }
  return (
    <div className="ac-split-wide" data-testid="academy-plan">
      <ol className="ac-col" style={{ gap: "var(--studio-space-2)", listStyle: "none", margin: 0, padding: 0 }} aria-label="Weeks">
        {plan.rows.map((row) => (
          <li key={row.week} className="sx-card ac-row" style={{ flexDirection: "row", gap: "var(--studio-space-4)" }}>
            <span className="sx-stat-label" style={{ width: 56 }}>Week {row.week}</span>
            <div className="ac-col ac-grow"><span className="ac-strong">{row.title}</span><span className="sx-meta">{row.meta}</span></div>
            <span className="ac-row"><Flame aria-hidden size={14} className="ac-ok" />Milestone: {row.milestone}</span>
            <span className="ac-row" style={{ width: 210 }}>
              {row.cohortPct === null ? <span className="ac-faint">—</span> : <><Bar pct={row.cohortPct} label={`Week ${row.week} cohort`} /><span className="sx-meta">{row.cohortPct}% of cohort</span></>}
            </span>
            <Pill tone={WEEK_STATUS[row.status].tone}>{WEEK_STATUS[row.status].label}</Pill>
          </li>
        ))}
      </ol>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
        <div className="sx-card">
          <span className="ac-strong">Reporting</span>
          <span className="sx-meta">Weekly report</span><span>{plan.reporting.schedule}</span>
          <span className="sx-meta">Contents</span><span>{plan.reporting.contents}</span>
          <span className="sx-meta">Never included</span><span>{plan.reporting.neverIncluded}</span>
        </div>
        <div className="ac-grid-2">
          <StatTile label="On track" value={plan.onTrack ? `${plan.onTrack.pct}%` : "—"} detail={plan.onTrack ? `${plan.onTrack.people} of ${plan.onTrack.total} people` : "Too few people"} />
          <StatTile label="Milestones" value={`${plan.milestones.done} of ${plan.milestones.total}`} detail={plan.milestones.nextAt ? `next ${shortDate(plan.milestones.nextAt)}` : "all done"} />
        </div>
        <div className="ac-callout">
          <span className="ac-strong">Education plan</span>
          <span>Custom curriculum, workshops, reporting. Contact us.</span>
          <div><a className="st-btn" data-variant="secondary" data-size="sm" href={`${ACADEMY_TEAMS_URL}#contact`} target="_blank" rel="noopener noreferrer"><Mail aria-hidden size={12} />Contact us</a></div>
        </div>
      </div>
    </div>
  );
}

