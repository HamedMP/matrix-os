import { Award, Lock, Sparkles } from "lucide-react";
import type { AcademyProfile, SkillRow, SkillState } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { SKILL_LABEL, SKILL_TONE, compactNumber } from "./format.js";
import { LevelMeter, SkillIcon, StatTile } from "./parts.js";

const GROUP_ORDER: SkillState[] = ["never_tried", "losing_time", "strong", "growing"];

function relativeAge(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / (60 * 24))}d ago`;
}

function SkillGroup({ state, skills }: { state: SkillState; skills: SkillRow[] }) {
  if (skills.length === 0) return null;
  return (
    <>
      <span className="ac-group-label">{SKILL_LABEL[state]} · {skills.length}</span>
      <ul className="ac-list" aria-label={SKILL_LABEL[state]}>
        {skills.map((skill) => (
          <li key={skill.id}>
            <SkillIcon id={skill.id} />
            <div className="ac-col ac-grow"><span>{skill.label}</span><span className="sx-meta">{skill.evidence ?? "—"}</span></div>
            <LevelMeter level={skill.level} state={skill.state} />
            <Pill tone={SKILL_TONE[skill.state]}>{SKILL_LABEL[skill.state]}</Pill>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Skill profile (Figma 86.2): skills grouped by state, time and tokens, style and the gap plan. */
export function SkillProfileBody({ profile, now = new Date(), onAddLessons }: { profile: AcademyProfile; now?: Date; onAddLessons?: (lessonIds: string[]) => void }) {
  if (!profile.enoughData) return <EmptyState icon={Award} title="Not enough data" description="Needs 10 sessions or the placement." />;
  const usage = profile.usage;
  return (
    <section className="ac-col" style={{ gap: "var(--studio-space-4)" }} aria-label="Skill profile" data-testid="skill-profile">
      <div className="ac-row ac-wrap">
        <span className="sx-meta">{profile.sessionCount.toLocaleString("en-US")} sessions · {profile.windowDays}d · {profile.computerName} ({relativeAge(profile.computedAt, now)})</span>
        <InfoTip label="Computed on your computer. Only you see it." />
        <span className="ac-grow" />
        {profile.sources.map((source) => (
          <Pill key={source.source} tone={source.uploaded ? "done" : "neutral"}>{source.source} · {source.uploaded ? source.sessions : "not uploaded"}</Pill>
        ))}
      </div>
      <div className="ac-split">
        <div className="ac-col">
          {GROUP_ORDER.map((state) => <SkillGroup key={state} state={state} skills={profile.skills.filter((skill) => skill.state === state)} />)}
        </div>
        <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
          {usage ? (
            <>
              <h2 className="sx-section-title">Time & tokens</h2>
              <div className="ac-grid-2">
                <StatTile label={`Tokens · ${profile.windowDays} days`} value={compactNumber(usage.tokens)} detail={`≈ $${Math.round(usage.listPriceUsd)} list price`} />
                <StatTile label="Cache hit" value={`${Math.round(usage.cacheHitPct)}%`} detail="Resume to save more" />
                <StatTile label="Lost to retries" value={`≈ ${usage.retryHours} h`} detail="Same failure, same fix" />
                <StatTile label="Context resets" value={String(usage.contextResets)} detail={`${usage.limitHits} limit hits`} />
              </div>
            </>
          ) : null}
          {profile.style.length > 0 ? (
            <div className="sx-card ac-row"><Sparkles aria-hidden size={14} className="ac-ok" /><span>Style: {profile.style.join(" · ")}</span></div>
          ) : null}
          {profile.gapPlan ? (
            <div className="ac-callout">
              <span className="ac-strong">Close your gaps</span>
              <span>{profile.gapPlan.lessonIds.length} lessons cover {profile.gapPlan.gapsCovered} of {profile.gapPlan.gapsTotal} gaps ({profile.gapPlan.minutes} min).</span>
              <div><Button tone="studio" size="sm" disabled={!onAddLessons} onClick={() => onAddLessons?.(profile.gapPlan!.lessonIds)}>Add lessons</Button></div>
            </div>
          ) : null}
          <div className="ac-row sx-meta">
            <Lock aria-hidden size={14} />
            <span className="ac-grow">Private profile. Org sees 5+ team aggregates only.</span>
            <InfoTip label="No transcripts, prompts, paths or cost leave your computer." />
          </div>
        </div>
      </div>
    </section>
  );
}
