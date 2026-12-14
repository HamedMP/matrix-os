import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, CircleX, File, FilePen, LoaderCircle, Minus, Search, Terminal, Wrench, type LucideIcon } from "lucide-react";
import "./work-steps.css";

export type WorkStepState = "running" | "completed" | "partial" | "stopped" | "failed";
export type WorkStepIcon = "read" | "search" | "command" | "edit" | "tool";

export interface WorkStep {
  id: string;
  /** Verb shown in medium weight ("Read", "Searched", "Ran"). */
  verb: string;
  /** Path, command or query, in mono. */
  detail?: string;
  icon: WorkStepIcon;
  state: WorkStepState;
  /** Short right-aligned meta ("0.1s", "exit 1"). Failed steps fall back to "failed". */
  meta?: string;
  /** Expandable output under the row. */
  output?: string;
}

const STEP_ICONS: Record<WorkStepIcon, LucideIcon> = { read: File, search: Search, command: Terminal, edit: FilePen, tool: Wrench };

/** "48s", "1m 12s", "2h 3m". */
export function formatWorkDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** A step's duration as Figma 3b.3 shows it: "0.1s" under a second, "12s", then "1m 12s". Undefined without both ends. */
export function formatStepDuration(startedAt?: string, endedAt?: string): string | undefined {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  const end = endedAt ? Date.parse(endedAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
  const ms = end - start;
  return ms < 1_000 ? `${(Math.max(ms, 100) / 1000).toFixed(1)}s` : formatWorkDuration(ms);
}

const TOOL_VERBS: Record<string, { verb: string; icon: WorkStepIcon }> = {
  read: { verb: "Read", icon: "read" },
  bash: { verb: "Ran", icon: "command" },
  command: { verb: "Ran", icon: "command" },
  grep: { verb: "Searched", icon: "search" },
  glob: { verb: "Searched", icon: "search" },
  web_search: { verb: "Searched", icon: "search" },
  websearch: { verb: "Searched", icon: "search" },
  edit: { verb: "Edited", icon: "edit" },
  multiedit: { verb: "Edited", icon: "edit" },
  write: { verb: "Wrote", icon: "edit" },
  file_change: { verb: "Edited", icon: "edit" },
  // Canonical activity labels (gateway claude-tool-preview.ts).
  "run command": { verb: "Ran", icon: "command" },
  "update file": { verb: "Edited", icon: "edit" },
  "search the web": { verb: "Searched", icon: "search" },
  "read file": { verb: "Read", icon: "read" },
  "list files": { verb: "Listed", icon: "read" },
  "find files": { verb: "Searched", icon: "search" },
  "search files": { verb: "Searched", icon: "search" },
};

/** Map a provider tool name or activity kind to the Figma verb and glyph; unknown names keep their label. */
export function workStepVerb(label: string, kind?: string): { verb: string; icon: WorkStepIcon } {
  const byLabel = TOOL_VERBS[label.trim().toLowerCase()];
  if (byLabel) return byLabel;
  const byKind = kind ? TOOL_VERBS[kind] : undefined;
  return { verb: label, icon: byKind?.icon ?? "tool" };
}

function StepState({ state }: { state: WorkStepState }) {
  if (state === "running") return <LoaderCircle className="st-work-state animate-spin motion-reduce:animate-none" data-state="running" aria-label="Running" strokeWidth={2} />;
  if (state === "failed") return <CircleX className="st-work-state" data-state="failed" aria-label="Failed" strokeWidth={2} />;
  if (state === "stopped" || state === "partial") return <Minus className="st-work-state" data-state={state} aria-label={state === "stopped" ? "Stopped" : "Partial"} strokeWidth={2} />;
  return <Check className="st-work-state" data-state="completed" aria-label="Done" strokeWidth={2.5} />;
}

export interface WorkStepRowProps {
  step: WorkStep;
  /** Accessible name for the row button ("Ran command: git status"). Defaults to verb + detail. */
  label?: string;
  /** Hover actions beside the row (Copy), outside the row button. */
  actions?: ReactNode;
  /** Render the row as a button even without output (hosts that announce every step). */
  interactive?: boolean;
  /** Extra class on the verb, e.g. a shimmer while reasoning. */
  verbClassName?: string;
}

/** Figma `Studio/Tool call` (3b.3 `3036:1815`): 26 px row, icon, verb, mono detail, meta, state. */
export function WorkStepRow({ step, label, actions, interactive, verbClassName }: WorkStepRowProps) {
  const [open, setOpen] = useState(false);
  const outputId = useId();
  const Icon = STEP_ICONS[step.icon];
  const meta = step.meta ?? (step.state === "failed" ? "failed" : undefined);
  const body = (
    <>
      <Icon className="st-work-icon" aria-hidden strokeWidth={1.75} />
      <span className={verbClassName ? `st-work-verb ${verbClassName}` : "st-work-verb"}>{step.verb}</span>
      <span className="st-work-detail" title={step.detail}>{step.detail ?? ""}</span>
      {meta ? <span className="st-work-meta" data-state={step.state}>{meta}</span> : null}
      <StepState state={step.state} />
    </>
  );
  const row = step.output || interactive ? (
    <button type="button" className="st-work-row" data-state={step.state} aria-label={label} aria-expanded={open}
      aria-controls={step.output ? outputId : undefined} onClick={() => step.output && setOpen((value) => !value)}>
      {body}
    </button>
  ) : <div className="st-work-row" data-state={step.state} aria-label={label}>{body}</div>;
  return (
    <div className="st-work-step">
      {actions ? <div className="st-work-line">{row}{actions}</div> : row}
      {open && step.output ? <pre id={outputId} className="st-work-output">{step.output}</pre> : null}
    </div>
  );
}

export interface WorkHeaderProps {
  /** "Working for 48s" / "Worked for 1m 12s"; also the accessible name. */
  label: string;
  /** Number of steps, shown as "· 4 steps"; omit to hide. */
  count?: number;
  expanded: boolean;
  /** Without a handler the header is static text (work still streaming in). */
  onToggle?: () => void;
  controls?: string;
}

/** Figma `Studio/Work header` (`3034:660`): 24 px, chevron, label, faint step count. */
export function WorkHeader({ label, count, expanded, onToggle, controls }: WorkHeaderProps) {
  const content = (
    <>
      <ChevronDown className="st-work-chevron" aria-hidden strokeWidth={2} />
      <span className="st-work-label">{label}</span>
      {count ? <span className="st-work-count" aria-hidden>{`· ${count} ${count === 1 ? "step" : "steps"}`}</span> : null}
    </>
  );
  if (!onToggle) return <div className="st-work-header" data-expanded={expanded ? "true" : "false"}>{content}</div>;
  return (
    <button type="button" className="st-work-header" data-expanded={expanded ? "true" : "false"} aria-label={label} aria-expanded={expanded} aria-controls={controls} onClick={onToggle}>
      {content}
    </button>
  );
}

export function WorkStepList<Step extends { id: string }>({
  id,
  steps,
  keepVisible,
  renderStep,
  children,
}: {
  id?: string;
  steps: readonly Step[];
  keepVisible?: (step: Step) => boolean;
  renderStep: (step: Step) => ReactNode;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const latest = steps.at(-1);
  const isVisible = (step: Step) => step === latest || keepVisible?.(step);
  const hiddenCount = steps.filter((step) => !isVisible(step)).length;
  return (
    <div id={id} className="st-work-list">
      {hiddenCount > 0 ? (
        <WorkHeader
          label={`${hiddenCount} previous ${hiddenCount === 1 ? "activity" : "activities"}`}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      ) : null}
      {(expanded ? steps : steps.filter(isVisible)).map((step) => (
        <Fragment key={step.id}>{renderStep(step)}</Fragment>
      ))}
      {children}
    </div>
  );
}

export interface WorkStepsProps {
  steps: WorkStep[];
  /** Epoch ms the work started; with `endedAt` (or now while running) it gives "Worked for 1m 12s". */
  startedAt?: number;
  endedAt?: number;
  running: boolean;
  /** Open by default while running, closed once done (Figma 3b.3 vs 4.2). */
  defaultOpen?: boolean;
  children?: ReactNode;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** Figma `Studio/Work header` (`3034:660`) plus its `Studio/Tool call` rows. */
export function WorkSteps({ steps, startedAt, endedAt, running, defaultOpen, children }: WorkStepsProps) {
  const [open, setOpen] = useState(defaultOpen ?? running);
  const listId = useId();
  const now = useNow(running && startedAt !== undefined);
  const end = running ? now : endedAt;
  const verb = running ? "Working" : "Worked";
  const label = startedAt !== undefined && end !== undefined && end >= startedAt ? `${verb} for ${formatWorkDuration(end - startedAt)}` : verb;
  return (
    <div className="st-work" data-running={running ? "true" : undefined}>
      <WorkHeader label={label} count={steps.length} expanded={open} onToggle={() => setOpen((value) => !value)} controls={listId} />
      {open ? (
        <WorkStepList id={listId} steps={steps} renderStep={(step) => <WorkStepRow step={step} />}>
          {children}
        </WorkStepList>
      ) : null}
    </div>
  );
}
