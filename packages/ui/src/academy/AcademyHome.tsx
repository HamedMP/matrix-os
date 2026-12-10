import { ArrowRight, Check, Download, Flame, Play, Sparkles } from "lucide-react";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import type { AcademyHome as AcademyHomeData, InsightPick } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { RabbitAvatar } from "../rabbits/RabbitAvatar.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { SectionHead, StatTile, TrackCard } from "./parts.js";

export interface AcademyHomeProps {
  home: AcademyHomeData;
  onOpenTrack: (trackId: string) => void;
  onStartLesson: (trackId: string, lessonId: string) => void;
  onBrowseTracks: () => void;
  onDismissPick: (pick: InsightPick) => void;
  onUploadHistory: () => void;
}

const SEVERITY: Record<InsightPick["severity"], string> = { low: "Low", medium: "Medium", high: "High" };
const PLACEHOLDER_SKILLS = ["Briefing an agent", "Plan mode", "Subagents & parallel work", "Tests before done"];

function PickCard({ pick, onFix, onDismiss }: { pick: InsightPick; onFix: () => void; onDismiss: () => void }) {
  return (
    <div className="sx-card" data-testid="insight-pick">
      <div className="ac-row">
        <Sparkles aria-hidden size={14} className="ac-ok" />
        <span className="sx-stat-label">From AI Insights</span>
        <span className="ac-grow" />
        <Pill tone="needs-you">{SEVERITY[pick.severity]}</Pill>
      </div>
      <h3 className="sx-card-title">{pick.title}</h3>
      <span className="sx-meta">{pick.detail}</span>
      <div className="sx-row-actions">
        <Button tone="studio" variant="secondary" size="sm" onClick={onFix}>Fix ({pick.minutes}m)</Button>
        <Button tone="studio" variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
      </div>
    </div>
  );
}

/** 86.6 No usage data yet: placement, starter tracks and the Advent banner. */
function NoDataHome({ home, onOpenTrack, onStartLesson, onUploadHistory }: AcademyHomeProps) {
  const { placement } = home;
  return (
    <>
      <div className="ac-split-wide">
        <section className="sx-card ac-col" aria-label="Find your AI level" style={{ padding: "var(--studio-space-6)", gap: "var(--studio-space-3)" }}>
          <RabbitAvatar look={MATRIX_RABBIT_LOOK} size={48} surface="light" />
          <h2 className="ac-h2">Find your AI level</h2>
          <span className="sx-meta">6 quick questions + 1 task to start.</span>
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" disabled={!placement} onClick={() => placement && onStartLesson(placement.trackId, placement.lessonId)}>
              <Play aria-hidden size={12} />Start placement
            </Button>
            <Button tone="studio" variant="secondary" size="sm" onClick={onUploadHistory}><Download aria-hidden size={12} />Upload history</Button>
          </div>
        </section>
        <section className="sx-card" aria-label="Skill profile">
          <h3 className="sx-card-title">Skill profile</h3>
          {PLACEHOLDER_SKILLS.map((label) => (
            <div key={label} className="ac-row"><span className="sx-meta ac-faint ac-grow">{label}</span><span className="ac-level" aria-hidden>{[1, 2, 3, 4, 5].map((step) => <span key={step} />)}</span></div>
          ))}
          <span className="sx-meta">Needs 10+ sessions or placement.</span>
        </section>
      </div>
      <SectionHead title="Start here"><span className="sx-meta">Free in every plan</span></SectionHead>
      <div className="ac-grid-3">{home.tracks.map((track) => <TrackCard key={track.id} track={track} onOpen={() => onOpenTrack(track.id)} />)}</div>
      {home.advent ? (
        <div className="ac-callout" data-tone="row">
          <Flame aria-hidden size={14} className="ac-ok" />
          <span className="ac-grow">{home.advent.text}</span>
          <InfoTip label="Short daily lessons on your Matrix computer." />
          <a className="st-btn" data-variant="secondary" data-size="sm" href={home.advent.url} target="_blank" rel="noopener noreferrer">Open Advent</a>
        </div>
      ) : null}
    </>
  );
}

/** Academy › Home (Figma 86.1, 86.6, 86.8): today's lesson, stats, picks from your history and your tracks. */
export function AcademyHome(props: AcademyHomeProps) {
  const { home, onOpenTrack, onStartLesson, onBrowseTracks, onDismissPick } = props;
  if (!home.hasData) return <NoDataHome {...props} />;
  const { today, stats, streak } = home;
  return (
    <>
      {today ? (
        <section className="sx-card ac-hero" aria-label="Today's lesson" data-testid="today-lesson">
          {home.tutor ? <RabbitAvatar look={home.tutor.look} size={56} surface="light" /> : null}
          <div className="ac-col" style={{ gap: "var(--studio-space-2)" }}>
            <span className="sx-stat-label">Today · {today.minutes} min · {today.position}</span>
            <h2 className="ac-h2">{today.title}</h2>
            <span className="sx-meta">Throwaway worktree{today.project ? ` on ${today.project}` : ""}. Keep only what works.</span>
            <div className="sx-row-actions">
              <Button tone="studio" size="sm" onClick={() => onStartLesson(today.trackId, today.lessonId)}><Play aria-hidden size={12} />Start lesson</Button>
              <Button tone="studio" variant="ghost" size="sm" onClick={onBrowseTracks}>Swap</Button>
              <span className="sx-meta ac-faint">{today.why}</span>
              <InfoTip label="Picked from your AI usage on this computer." />
            </div>
          </div>
        </section>
      ) : null}
      <div className="ac-grid-4">
        <StatTile label="Streak" value={`${streak.current} days`} detail={`Best ${streak.best} · ${streak.freezes} freeze left`} />
        <StatTile label="Lessons done" value={String(stats.lessonsDone)} detail={`${stats.lessonsThisWeek} this week`} />
        <StatTile label="Findings fixed" value={`${stats.findingsFixed} of ${stats.findingsTotal}`} detail="AI Insights · daily" />
        <StatTile label="Est. time back" value={stats.hoursBackPerWeek === null ? "—" : `≈ ${stats.hoursBackPerWeek} h / week`} detail="Fewer retries & resets" />
      </div>
      <div className="ac-home-cols">
        <section className="ac-col" style={{ gap: "var(--studio-space-3)" }} aria-label="Picked from your history">
          <SectionHead title="Picked from your history" />
          {home.picks.length === 0 ? <span className="sx-meta">Nothing to fix right now.</span> : null}
          {home.picks.map((pick) => (
            <PickCard key={pick.id} pick={pick} onFix={() => onStartLesson(pick.trackId, pick.lessonId)} onDismiss={() => onDismissPick(pick)} />
          ))}
        </section>
        <section className="ac-col" style={{ gap: "var(--studio-space-3)" }} aria-label="Your tracks">
          <SectionHead title="Your tracks"><button type="button" className="ac-link" onClick={onBrowseTracks}>See all {home.trackTotal}</button></SectionHead>
          <div className="ac-grid-2">
            {home.tracks.map((track) => <TrackCard key={track.id} track={track} recommended={track.tag === "Fits your gaps"} onOpen={() => onOpenTrack(track.id)} />)}
          </div>
        </section>
      </div>
    </>
  );
}

const DAYS = [["mon", "M"], ["tue", "T"], ["wed", "W"], ["thu", "T"], ["fri", "F"], ["sat", "S"], ["sun", "S"]] as const;

/** Right column (86.1): tutor, this week and the skill profile summary. */
export function AcademyAside({ home, onOpenProfile, onAskTutor, onOpenSettings }: {
  home: AcademyHomeData;
  onOpenProfile: () => void;
  onAskTutor?: () => void;
  onOpenSettings?: () => void;
}) {
  const counts = home.skillCounts;
  return (
    <>
      <h2 className="sx-section-title">Your tutor</h2>
      {home.tutor ? (
        <div className="sx-card" data-testid="academy-tutor">
          <div className="ac-row">
            <RabbitAvatar look={home.tutor.look} size={32} surface="light" />
            <div className="ac-col"><span className="sx-card-title">{home.tutor.name}</span><span className="sx-meta">Tutor role · {home.tutor.computerName}</span></div>
          </div>
          {home.tutor.tip ? <p className="ac-bubble" style={{ margin: 0 }}>{home.tutor.tip}</p> : null}
          <div className="sx-row-actions">
            <Button tone="studio" variant="secondary" size="sm" disabled={!onAskTutor} onClick={onAskTutor}>Ask {home.tutor.name}</Button>
            <Button tone="studio" variant="ghost" size="sm" disabled={!onOpenSettings} onClick={onOpenSettings}>Settings</Button>
          </div>
        </div>
      ) : <span className="sx-meta">No tutor yet</span>}
      <h2 className="sx-section-title">This week</h2>
      <ol className="ac-week" aria-label="This week">
        {DAYS.map(([id, letter], index) => {
          const day = home.streak.week[index] ?? "future";
          return (
            <li key={id} aria-label={`${id} ${day}`}>
              <span className="ac-day" data-day={day}>{day === "done" ? <Check aria-hidden /> : day === "today" ? <Flame aria-hidden /> : null}</span>
              {letter}
            </li>
          );
        })}
      </ol>
      <span className="sx-meta">Goal: 1 lesson or fix/day. {home.streak.freezes} freeze left.</span>
      <h2 className="sx-section-title">Skill profile</h2>
      <div className="sx-row-actions">
        {counts.strong ? <Pill tone="done">{counts.strong} strong</Pill> : null}
        {counts.growing ? <Pill tone="info">{counts.growing} growing</Pill> : null}
        {counts.never_tried ? <Pill tone="neutral">{counts.never_tried} never tried</Pill> : null}
        {counts.losing_time ? <Pill tone="needs-you">{counts.losing_time} losing time</Pill> : null}
      </div>
      <div><Button tone="studio" variant="ghost" size="sm" onClick={onOpenProfile}><ArrowRight aria-hidden size={12} />View profile</Button></div>
    </>
  );
}
