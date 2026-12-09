import type { ReactNode } from "react";
import {
  ArrowRightLeft, Brain, CheckCheck, FileText, GitFork, GraduationCap, History, ListChecks, MessageSquare, Plug, RefreshCcw, ShieldCheck,
  Sparkles, Split, Workflow, type LucideIcon,
} from "lucide-react";
import type { SkillId, SkillState, TrackSummary } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";

/** Figma 86.0 Academy/Stat tile. */
export function StatTile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="sx-card">
      <span className="sx-stat-label">{label}</span>
      <span className="sx-stat-value">{value}</span>
      <span className="sx-meta">{detail}</span>
    </div>
  );
}

export function IconTile({ icon: Icon = GraduationCap, size, tone }: { icon?: LucideIcon; size?: "lg"; tone?: "done" }) {
  return <span className="ac-icon-tile" data-size={size} data-tone={tone} aria-hidden><Icon strokeWidth={1.75} /></span>;
}

/** Plain progress bar; `pct` 0–100. */
export function Bar({ pct, tone, label }: { pct: number; tone?: "done" | "warn"; label?: string }) {
  const value = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <span className="ac-bar" data-tone={tone} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={label}>
      <span style={{ width: `${value}%` }} />
    </span>
  );
}

/** Stacked bar for finished / in progress / not started (86.11) and passed / working / stuck (86.13). */
export function StackBar({ parts, label }: { parts: Array<{ value: number; tone: "done" | "info" | "idle" | "warn" }>; label: string }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0) || 1;
  return (
    <span className="ac-bar" data-size="lg" role="img" aria-label={label}>
      {parts.map((part, index) => <span key={index} data-tone={part.tone} style={{ width: `${(part.value / total) * 100}%` }} />)}
    </span>
  );
}

export const SKILL_TONE: Record<SkillState, PillTone> = { strong: "done", growing: "info", never_tried: "neutral", losing_time: "needs-you" };
export const SKILL_LABEL: Record<SkillState, string> = { strong: "Strong", growing: "Growing", never_tried: "Never tried", losing_time: "Losing time" };

/** Figma 86.0 Academy/Skill row level: five segments, coloured by state. */
export function LevelMeter({ level, state }: { level: number; state: SkillState }) {
  return (
    <span className="ac-level" data-state={state} role="img" aria-label={`Level ${level} of 5`}>
      {[1, 2, 3, 4, 5].map((step) => <span key={step} data-on={step <= level} />)}
    </span>
  );
}

const SKILL_ICON: Record<SkillId, LucideIcon> = {
  plan_mode: ListChecks, subagents: Split, mcp_tools: Plug, skills: Sparkles, failure_recovery: RefreshCcw, context: History,
  tests_before_done: CheckCheck, permission_profiles: ShieldCheck, session_reuse: ArrowRightLeft, model_choice: Brain,
  project_instructions: FileText, clear_briefs: MessageSquare, multi_harness: Workflow,
};

export function SkillIcon({ id }: { id: SkillId }) {
  const Icon = SKILL_ICON[id] ?? GitFork;
  return <Icon className="ac-skill-icon" aria-hidden strokeWidth={1.75} />;
}

/** Figma 86.0 Academy/Track card. */
export function TrackCard({ track, onOpen, recommended = false }: { track: TrackSummary; onOpen: () => void; recommended?: boolean }) {
  const started = track.lessonsDone > 0;
  const meta = [`${track.lessonCount} lessons`, track.estimate, track.meta].filter(Boolean).join(" · ");
  let progressNote = recommended ? "Recommended" : "Not started";
  if (started) progressNote = `${track.lessonsDone} of ${track.lessonCount}`;
  return (
    <div className="sx-card" data-testid="track-card">
      <div className="ac-row">
        <IconTile />
        <span className="ac-grow" />
        {track.tag ? <Pill tone={track.tag === "Fits your gaps" ? "info" : "neutral"}>{track.tag}</Pill> : null}
      </div>
      <h3 className="sx-card-title">{track.title}</h3>
      <span className="sx-meta">{track.blurb}</span>
      <span className="sx-meta ac-faint">{meta}</span>
      <div className="ac-row">
        <Bar pct={(track.lessonsDone / track.lessonCount) * 100} label={`${track.title} progress`} />
        <span className="sx-meta">{progressNote}</span>
      </div>
      <div className="sx-row-actions">
        <Button tone="studio" size="sm" variant={started ? "primary" : "secondary"} onClick={onOpen}>{started ? "Continue" : "Start track"}</Button>
      </div>
    </div>
  );
}

export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ac-section-head">
      <h2 className="sx-section-title">{title}</h2>
      {children}
    </div>
  );
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const WEEKDAY_DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export function shortDate(iso: string): string { return SHORT_DATE.format(new Date(iso)); }
export function longDate(iso: string): string { return LONG_DATE.format(new Date(iso)); }
export function weekdayDate(iso: string): string { return WEEKDAY_DATE.format(new Date(iso)); }

/** 48_200_000 → "48.2M". */
export function compactNumber(value: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/** The Academy page frame: each tab renders its own header actions, aside and subtitle into it. */
export interface AcademyPageProps {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  aside?: ReactNode;
  /** First run hides the tabs (86.5). */
  hideTabs?: boolean;
  children: ReactNode;
}
export type AcademyPage = (props: AcademyPageProps) => ReactNode;
