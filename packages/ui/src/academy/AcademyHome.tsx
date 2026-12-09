import { Flame, GraduationCap, Play, Sparkles } from "lucide-react";
import type { AcademyHome as AcademyHomeData, TrackSummary } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { InfoTip } from "../studio-section/SectionStates.js";

function StatTile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="sx-card">
      <span className="sx-stat-label">{label}</span>
      <span className="sx-stat-value">{value}</span>
      <span className="sx-meta">{detail}</span>
    </div>
  );
}

export function TrackCard({ track, onOpen }: { track: TrackSummary; onOpen: () => void }) {
  const started = track.lessonsDone > 0;
  return (
    <div className="sx-card" data-testid="track-card">
      <div className="sx-list-row">
        <GraduationCap aria-hidden size={16} />
        <span className="sx-spacer" />
        {track.tag ? <Pill tone={track.tag === "Fits your gaps" ? "info" : "neutral"}>{track.tag}</Pill> : null}
      </div>
      <h3 className="sx-card-title">{track.title}</h3>
      <span className="sx-meta">{track.blurb}</span>
      <span className="sx-meta">{track.lessonCount} lessons · {track.estimate}</span>
      <span className="sx-meter"><span style={{ width: `${(track.lessonsDone / track.lessonCount) * 100}%` }} /></span>
      <div className="sx-row-actions">
        <Button tone="studio" size="sm" variant={started ? "primary" : "secondary"} onClick={onOpen}>{started ? "Continue" : "Start track"}</Button>
        {started ? <span className="sx-meta">{track.lessonsDone} of {track.lessonCount}</span> : null}
      </div>
    </div>
  );
}

export interface AcademyHomeProps {
  home: AcademyHomeData;
  onOpenTrack: (trackId: string) => void;
  onStartLesson: (trackId: string, lessonId: string) => void;
}

/** Academy › Home (Figma 86.1, 86.6, 86.8): today's lesson, stats, picks from your history and your tracks. */
export function AcademyHome({ home, onOpenTrack, onStartLesson }: AcademyHomeProps) {
  if (!home.hasData) {
    return (
      <>
        <EmptyState icon={Sparkles} title="No usage data yet" description="A 5-minute placement sets your level."
          actions={<Button tone="studio" size="sm" disabled>Start placement</Button>} />
        <SectionHeader label="Starter tracks" count={home.tracks.length} />
        <div className="sx-grid">{home.tracks.map((track) => <TrackCard key={track.id} track={track} onOpen={() => onOpenTrack(track.id)} />)}</div>
      </>
    );
  }
  const { today, stats, streak } = home;
  return (
    <>
      {today ? (
        <section className="sx-card" aria-label="Today's lesson" data-testid="today-lesson">
          <span className="sx-stat-label">Today · {today.minutes} min · {today.position}</span>
          <h2 className="sx-section-title">{today.title}</h2>
          <span className="sx-meta">Throwaway worktree. Keep only what works.</span>
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" onClick={() => onStartLesson(today.trackId, today.lessonId)}><Play aria-hidden size={12} />Start lesson</Button>
            <span className="sx-meta">{today.why}</span>
            <InfoTip label="Picked from your AI usage on this computer." />
          </div>
        </section>
      ) : null}
      <div className="sx-grid">
        <StatTile label="Streak" value={`${streak.current} days`} detail={`Best ${streak.best} · ${streak.freezes} freeze left`} />
        <StatTile label="Lessons done" value={String(stats.lessonsDone)} detail={`${stats.lessonsThisWeek} this week`} />
        <StatTile label="Findings fixed" value={`${stats.findingsFixed} of ${stats.findingsTotal}`} detail="AI Insights · daily" />
        <StatTile label="Est. time back" value={stats.hoursBackPerWeek === null ? "—" : `≈ ${stats.hoursBackPerWeek} h / week`} detail="Fewer retries & resets" />
      </div>
      <SectionHeader label="Picked from your history" count={home.picks.length} />
      <div className="sx-grid">
        {home.picks.map((pick) => (
          <div key={pick.id} className="sx-card">
            <div className="sx-list-row"><Flame aria-hidden size={12} /><span className="sx-stat-label">From AI Insights</span><span className="sx-spacer" /><Pill tone="needs-you">{pick.severity}</Pill></div>
            <h3 className="sx-card-title">{pick.title}</h3>
            <span className="sx-meta">{pick.detail}</span>
            <div className="sx-row-actions"><Button tone="studio" variant="secondary" size="sm" disabled>Fix ({pick.minutes}m)</Button></div>
          </div>
        ))}
      </div>
      <SectionHeader label="Your tracks" count={home.tracks.length} />
      <div className="sx-grid">{home.tracks.map((track) => <TrackCard key={track.id} track={track} onOpen={() => onOpenTrack(track.id)} />)}</div>
    </>
  );
}

const DAYS = [["mon", "M"], ["tue", "T"], ["wed", "W"], ["thu", "T"], ["fri", "F"], ["sat", "S"], ["sun", "S"]] as const;

/** Right column (86.1): tutor, this week and the skill profile summary. */
export function AcademyAside({ home, onOpenProfile }: { home: AcademyHomeData; onOpenProfile: () => void }) {
  return (
    <>
      <h2 className="sx-section-title">Your tutor</h2>
      {home.tutor ? (
        <div className="sx-card">
          <span className="sx-card-title">{home.tutor.name}</span>
          <span className="sx-meta">Tutor · {home.tutor.computerName}</span>
          {home.tutor.tip ? <span>{home.tutor.tip}</span> : null}
        </div>
      ) : <span className="sx-meta">No tutor yet</span>}
      <h2 className="sx-section-title">This week</h2>
      <ol className="sx-list-row" aria-label="This week">
        {DAYS.map(([id, letter], index) => {
          const day = home.streak.week[index] ?? "future";
          return (
            <li key={id} className="sx-meta" aria-label={`${id} ${day}`} style={{ listStyle: "none" }}>
              <Pill tone={day === "done" ? "done" : day === "today" ? "info" : "neutral"}>{letter}</Pill>
            </li>
          );
        })}
      </ol>
      <h2 className="sx-section-title">Skill profile</h2>
      <div className="sx-row-actions">
        {home.skillCounts.strong ? <Pill tone="done">{home.skillCounts.strong} strong</Pill> : null}
        {home.skillCounts.growing ? <Pill tone="info">{home.skillCounts.growing} growing</Pill> : null}
        {home.skillCounts.never_tried ? <Pill tone="neutral">{home.skillCounts.never_tried} never tried</Pill> : null}
        {home.skillCounts.losing_time ? <Pill tone="failed">{home.skillCounts.losing_time} losing time</Pill> : null}
      </div>
      <Button tone="studio" variant="ghost" size="sm" onClick={onOpenProfile}>View profile</Button>
    </>
  );
}
