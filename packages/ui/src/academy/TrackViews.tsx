import { useState } from "react";
import { ArrowLeft, CheckCircle2, Circle, CircleDot, GitBranch, Lock, Play, Sparkles } from "lucide-react";
import type { AcademyClient } from "@matrix-os/client";
import type { Lesson, TrackDetail } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { shortDate } from "./format.js";
import { Bar, IconTile, TrackCard } from "./parts.js";

/** Tracks › all tracks ("Browse tracks", "See all"). */
export function TracksListView({ client, onOpenTrack }: { client: AcademyClient; onOpenTrack: (trackId: string) => void }) {
  const tracks = useSectionResource((signal) => client.tracks.list({ signal }), "academy-tracks");
  if (!tracks.data) return tracks.status === "error" ? <SectionError title="Tracks unavailable" onRetry={tracks.reload} /> : <SectionLoading slow={tracks.slow} label="Loading tracks" />;
  return (
    <div className="ac-grid-3" data-testid="track-list">
      {tracks.data.map((track) => <TrackCard key={track.id} track={track} recommended={track.tag === "Fits your gaps"} onOpen={() => onOpenTrack(track.id)} />)}
    </div>
  );
}

function LessonMark({ state }: { state: Lesson["state"] }) {
  const Icon = state === "done" ? CheckCircle2 : state === "in_progress" ? CircleDot : state === "locked" ? Lock : Circle;
  return <span className="ac-lesson-mark" data-state={state}><Icon aria-label={state.replace("_", " ")} strokeWidth={state === "locked" ? 1.75 : 2} /></span>;
}

function lessonLine(lesson: Lesson, index: number): string {
  if (lesson.state === "done") return `${lesson.mins} min · ${lesson.doneFromHistory ? "done from your history" : lesson.doneAt ? `done ${shortDate(lesson.doneAt)}` : "done"}`;
  if (lesson.state === "locked") return `Unlocks after lesson ${index}`;
  return `${lesson.mins} min · ${lesson.summary}`;
}

export interface TrackDetailBodyProps {
  detail: TrackDetail;
  onBack: () => void;
  onStart: (lessonId: string, project: string | null) => void;
}

/** Track detail (Figma 86.3): lessons, the practice project and how the current lesson is checked. */
export function TrackDetailBody({ detail, onBack, onStart }: TrackDetailBodyProps) {
  const { track, lessons } = detail;
  const current = lessons.find((lesson) => lesson.state === "in_progress") ?? lessons.find((lesson) => lesson.state === "not_started") ?? null;
  const currentIndex = current ? lessons.indexOf(current) : -1;
  const [project, setProject] = useState<string>(detail.projects[0]?.id ?? "sample");
  const projectId = project === "sample" ? null : project;
  const chosen = detail.projects.find((entry) => entry.id === project) ?? null;
  const done = lessons.filter((lesson) => lesson.state === "done").length;
  return (
    <section className="ac-col" style={{ gap: "var(--studio-space-4)" }} aria-label={track.title} data-testid="track-detail">
      <div><Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ArrowLeft aria-hidden size={12} />All tracks</Button></div>
      <div className="sx-card ac-hero">
        <IconTile size="lg" />
        <div className="ac-col ac-grow" style={{ gap: "var(--studio-space-2)" }}>
          <h2 className="ac-display">{track.title}</h2>
          <span className="sx-meta">{track.blurb}</span>
          <div className="ac-row ac-wrap">
            <Pill>{track.lessonCount} lessons</Pill><Pill>{track.estimate}</Pill><Pill tone="info">Runs on your repo</Pill>
            {detail.certificate ? <Pill tone="done">Certificate</Pill> : null}
          </div>
        </div>
        <div className="ac-col" style={{ gap: "var(--studio-space-2)", minWidth: 220 }}>
          <div className="ac-row"><Bar pct={(done / track.lessonCount) * 100} label={`${track.title} progress`} /><span className="sx-meta">{done} of {track.lessonCount} done</span></div>
          <div><Button tone="studio" size="md" disabled={!current} onClick={() => current && onStart(current.id, projectId)}><Play aria-hidden />{done > 0 ? "Continue" : "Start"}</Button></div>
          {detail.lastActivityAt ? <span className="sx-meta ac-faint">Last: {shortDate(detail.lastActivityAt)} · streak {detail.streakDays} days</span> : null}
        </div>
      </div>
      <div className="ac-split">
        <div className="ac-col">
          <h2 className="sx-section-title">Lessons</h2>
          <ol className="ac-list" aria-label="Lessons">
            {lessons.map((lesson, index) => (
              <li key={lesson.id} data-current={lesson === current} data-locked={lesson.state === "locked"}>
                <LessonMark state={lesson.state} />
                <div className="ac-col ac-grow"><span>{lesson.title}</span><span className="sx-meta">{lessonLine(lesson, index)}</span></div>
                {lesson.state === "done" || lesson.state === "not_started" || lesson.state === "in_progress" ? (
                  <Button tone="studio" variant={lesson === current ? "primary" : "ghost"} size="sm" onClick={() => onStart(lesson.id, projectId)}>{lesson.state === "done" ? "Redo" : "Start"}</Button>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
        <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
          <div className="sx-card">
            <div className="ac-row">
              <span className="sx-card-title ac-grow">Practice project</span>
              <Select value={project} onValueChange={setProject}>
                <SelectTrigger tone="studio" aria-label="Practice project"><SelectValue /></SelectTrigger>
                <SelectContent className="ph-no-capture">
                  {detail.projects.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.name} · {entry.computerName}</SelectItem>)}
                  <SelectItem value="sample">Sample repo</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {chosen ? <div className="ac-row"><span className="ac-strong">{chosen.name}</span><span className="sx-meta ac-faint">{chosen.branch}</span></div> : null}
            <div className="ac-row sx-meta"><GitBranch aria-hidden size={14} /><span className="ac-grow">Throwaway worktree. Keep to save; auto-cleaned in 7d.</span><InfoTip label="Your real checkout is never touched." /></div>
            <span className="sx-meta ac-faint">No project? Use sample repo.</span>
          </div>
          {current && current.checks.length > 0 ? (
            <div className="sx-card" aria-label={`Lesson ${currentIndex + 1} checks`}>
              <span className="sx-card-title">Lesson {currentIndex + 1} checks</span>
              <ul className="ac-list" style={{ gap: 0 }}>{current.checks.map((check) => <li key={check} style={{ padding: "4px 0" }}><Circle aria-hidden size={14} className="ac-faint" />{check}</li>)}</ul>
              <span className="sx-meta">Runs locally on {chosen?.computerName ?? "your computer"}. Private attempts.</span>
            </div>
          ) : null}
          <div className="ac-callout" data-tone="row"><Sparkles aria-hidden size={14} /><span className="ac-grow">{detail.why}</span><InfoTip label="Lessons your history already proves are marked done." /></div>
        </div>
      </div>
    </section>
  );
}

export function TrackDetailView({ client, trackId, onBack, onStart }: { client: AcademyClient; trackId: string } & Omit<TrackDetailBodyProps, "detail">) {
  const detail = useSectionResource((signal) => client.tracks.get({ trackId }, { signal }), `track:${trackId}`);
  if (!detail.data) return detail.status === "error" ? <SectionError title="Track unavailable" onRetry={detail.reload} /> : <SectionLoading slow={detail.slow} label="Loading track" />;
  return <TrackDetailBody key={detail.data.track.id} detail={detail.data} onBack={onBack} onStart={onStart} />;
}
