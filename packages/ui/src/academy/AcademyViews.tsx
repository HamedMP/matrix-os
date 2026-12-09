import { useState } from "react";
import { Award, CheckCircle2, Users } from "lucide-react";
import type { AcademyClient, AcademyOrgClient } from "@matrix-os/client";
import type { CheckResult, ExerciseRun, SkillState } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

const SKILL_TONE: Record<SkillState, PillTone> = { strong: "done", growing: "info", never_tried: "neutral", losing_time: "failed" };
const SKILL_LABEL: Record<SkillState, string> = { strong: "strong", growing: "growing", never_tried: "never tried", losing_time: "losing time" };

/** Skill profile (Figma 86.2): skills with level and evidence; "not enough data" under 10 sessions. */
export function SkillProfileView({ client }: { client: AcademyClient }) {
  const profile = useSectionResource((signal) => client.profile({ signal }), "academy-profile");
  if (!profile.data) return profile.status === "error" ? <SectionError title="Profile unavailable" onRetry={profile.reload} /> : <SectionLoading slow={profile.slow} label="Loading profile" />;
  if (!profile.data.enoughData) return <EmptyState icon={Award} title="Not enough data" description="Needs 10 sessions or the placement." />;
  return (
    <section className="sx-body" aria-label="Skill profile" data-testid="skill-profile">
      <SectionHeader label="Skills" count={profile.data.skills.length} note={`${profile.data.sessionCount} sessions`} actions={<InfoTip label="Computed on your computer. Only you see it." />} />
      <table className="sx-table">
        <thead><tr><th>Skill</th><th>Level</th><th>State</th><th>Evidence</th></tr></thead>
        <tbody>
          {profile.data.skills.map((skill) => (
            <tr key={skill.id}>
              <td>{skill.label}</td>
              <td>{skill.level} / 5</td>
              <td><Pill tone={SKILL_TONE[skill.state]}>{SKILL_LABEL[skill.state]}</Pill></td>
              <td className="sx-meta">{skill.evidence ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function checkLine(check: CheckResult): string {
  if (check.status === "passed") return `Passed · +${check.points} points`;
  if (check.status === "failed") return `Not yet · ${check.failedCriteria.join(" · ")}`;
  return "Check couldn't run";
}

/** Lesson running (Figma 86.4): the exercise worktree, Run check and Keep. */
export function LessonRunPanel({ client, run, onDone }: { client: AcademyClient; run: ExerciseRun; onDone: () => void }) {
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const runCheck = () => {
    setBusy(true);
    client.runs.check({ runId: run.id }).then(setCheck, (cause: unknown) => {
      console.warn("[academy] check failed", cause instanceof Error ? cause.name : "UnknownError");
      setCheck({ status: "couldnt_run" });
    }).finally(() => setBusy(false));
  };
  return (
    <section className="sx-card" aria-label="Lesson running" data-testid="lesson-run">
      <span className="sx-card-title">Exercise</span>
      <span className="sx-meta sx-mono">{run.branch}</span>
      {check ? <span role="status" className="sx-meta">{checkLine(check)}</span> : null}
      <div className="sx-row-actions">
        <Button tone="studio" size="sm" disabled={busy} onClick={runCheck}>{check?.status === "couldnt_run" ? "Retry check" : "Run check"}</Button>
        <Button tone="studio" variant="secondary" size="sm" disabled={check?.status !== "passed"} onClick={() => { void client.runs.keep({ runId: run.id }).then(onDone, onDone); }}>Keep</Button>
      </div>
    </section>
  );
}

/** Track detail (Figma 86.3): lessons, those proven by history marked done, and Start. */
export function TrackDetailView({ client, trackId, onBack, onStart }: { client: AcademyClient; trackId: string; onBack: () => void; onStart: (lessonId: string) => void }) {
  const detail = useSectionResource((signal) => client.tracks.get({ trackId }, { signal }), `track:${trackId}`);
  if (!detail.data) return detail.status === "error" ? <SectionError title="Track unavailable" onRetry={detail.reload} /> : <SectionLoading slow={detail.slow} label="Loading track" />;
  return (
    <section className="sx-body" aria-label={detail.data.track.title} data-testid="track-detail">
      <div className="sx-list-row">
        <Button tone="studio" variant="ghost" size="sm" onClick={onBack}>Back</Button>
        <h2 className="sx-section-title">{detail.data.track.title}</h2>
        <InfoTip label={detail.data.why} />
      </div>
      <ol className="sx-list">
        {detail.data.lessons.map((lesson, index) => (
          <li key={lesson.id} className="sx-card" style={{ flexDirection: "row", alignItems: "center" }}>
            {lesson.state === "done" ? <CheckCircle2 aria-label="Done" size={14} /> : <span className="sx-meta">{index + 1}</span>}
            <span>{lesson.title}</span>
            <span className="sx-meta">{lesson.mins} min{lesson.doneFromHistory ? " · done from your history" : ""}</span>
            <span className="sx-spacer" />
            <Button tone="studio" size="sm" variant={lesson.state === "done" ? "secondary" : "primary"} onClick={() => onStart(lesson.id)}>{lesson.state === "done" ? "Redo" : "Start"}</Button>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Certificates (Figma 86.7): private by default; Create verify link publishes. */
export function CertificatesView({ client }: { client: AcademyClient }) {
  const certs = useSectionResource((signal) => client.certificates.list({ signal }), "academy-certs");
  if (!certs.data) return certs.status === "error" ? <SectionError title="Certificates unavailable" onRetry={certs.reload} /> : <SectionLoading slow={certs.slow} label="Loading certificates" />;
  if (certs.data.length === 0) return <EmptyState icon={Award} title="No certificates yet" description="Finish a track to earn one." />;
  return (
    <ul className="sx-list" aria-label="Certificates">
      {certs.data.map((cert) => (
        <li key={cert.id} className="sx-card" style={{ flexDirection: "row", alignItems: "center" }}>
          <Award aria-hidden size={16} />
          <span className="sx-card-title">{cert.trackTitle}</span>
          <Pill tone={cert.state === "published" ? "done" : "neutral"}>{cert.state}</Pill>
          {cert.verifyUrl ? <span className="sx-meta sx-mono">{cert.verifyUrl}</span> : null}
          <span className="sx-spacer" />
          <Button tone="studio" size="sm" variant={cert.state === "private" ? "primary" : "secondary"} disabled={cert.state === "revoked"}
            onClick={() => {
              const write = cert.state === "private" ? client.certificates.publish({ id: cert.id }) : client.certificates.unpublish({ id: cert.id });
              void write.then(certs.reload, certs.reload);
            }}>
            {cert.state === "private" ? "Create verify link" : "Make private"}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Academy for teams (Figma 86.9, 86.12): aggregates of 5+ only; smaller cells read "Too few people to show". */
export function TeamView({ client, orgId }: { client: AcademyOrgClient; orgId: string }) {
  const overview = useSectionResource((signal) => client.overview({ orgId, period: "month" }, { signal }), `academy-team:${orgId}`);
  if (!overview.data) return overview.status === "error" ? <SectionError title="Team view unavailable" onRetry={overview.reload} /> : <SectionLoading slow={overview.slow} label="Loading team" />;
  if (overview.data.status === "not_enabled") {
    return <EmptyState icon={Users} title="Academy for teams" description="Aggregate progress for your org." actions={<Button tone="studio" size="sm" disabled>Contact us</Button>} />;
  }
  const { totals, rows } = overview.data;
  return (
    <section className="sx-body" aria-label="Team" data-testid="academy-team">
      <SectionHeader label="Teams" count={rows.length} note={`${totals.people} people · ${totals.activePct === null ? "—" : `${totals.activePct}% active`}`} actions={<InfoTip label="Only groups of 5 or more are shown. No transcripts, prompts or paths." />} />
      <table className="sx-table">
        <thead><tr><th>Team</th><th>People</th><th>Adoption</th><th>Lessons / person</th><th>Top gap</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.groupId}>
              <td>{row.name}</td>
              <td>{row.people}</td>
              {row.adoptionPct === null
                ? <td colSpan={3} className="sx-meta">Too few people to show</td>
                : <><td>{row.adoptionPct}%</td><td>{row.lessonsPerPerson ?? "—"}</td><td>{row.topGap?.replaceAll("_", " ") ?? "—"}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
