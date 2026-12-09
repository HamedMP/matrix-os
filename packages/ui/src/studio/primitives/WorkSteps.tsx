import { useEffect, useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, CircleX, File, FilePen, LoaderCircle, Minus, Search, Terminal, Wrench, type LucideIcon } from "lucide-react";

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
};

/** Map a provider tool name or activity kind to the Figma verb and glyph; unknown names keep their label. */
export function workStepVerb(label: string, kind?: string): { verb: string; icon: WorkStepIcon } {
  const byLabel = TOOL_VERBS[label.trim().toLowerCase()];
  if (byLabel) return byLabel;
  const byKind = kind ? TOOL_VERBS[kind] : undefined;
  return { verb: label, icon: byKind?.icon ?? "tool" };
}

function StepState({ state }: { state: WorkStepState }) {
  if (state === "running") return <LoaderCircle className="st-work-state" data-state="running" aria-label="Running" strokeWidth={2} />;
  if (state === "failed") return <CircleX className="st-work-state" data-state="failed" aria-label="Failed" strokeWidth={2} />;
  if (state === "stopped" || state === "partial") return <Minus className="st-work-state" data-state={state} aria-label={state === "stopped" ? "Stopped" : "Partial"} strokeWidth={2} />;
  return <Check className="st-work-state" data-state="completed" aria-label="Done" strokeWidth={2.5} />;
}

/** Figma `Studio/Tool call` (3b.3 `3036:1815`): 26 px row, icon, verb, mono detail, meta, state. */
export function WorkStepRow({ step }: { step: WorkStep }) {
  const [open, setOpen] = useState(false);
  const outputId = useId();
  const Icon = STEP_ICONS[step.icon];
  const meta = step.meta ?? (step.state === "failed" ? "failed" : undefined);
  const body = (
    <>
      <Icon className="st-work-icon" aria-hidden strokeWidth={1.75} />
      <span className="st-work-verb">{step.verb}</span>
      <span className="st-work-detail" title={step.detail}>{step.detail ?? ""}</span>
      {meta ? <span className="st-work-meta" data-state={step.state}>{meta}</span> : null}
      <StepState state={step.state} />
    </>
  );
  if (!step.output) return <div className="st-work-row" data-state={step.state}>{body}</div>;
  return (
    <div className="st-work-step">
      <button type="button" className="st-work-row" data-state={step.state} aria-expanded={open} aria-controls={outputId} onClick={() => setOpen((value) => !value)}>
        {body}
      </button>
      {open ? <pre id={outputId} className="st-work-output">{step.output}</pre> : null}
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
  const count = `· ${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  return (
    <div className="st-work" data-running={running ? "true" : undefined}>
      <button type="button" className="st-work-header" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((value) => !value)}>
        <ChevronDown className="st-work-chevron" aria-hidden strokeWidth={2} />
        <span className="st-work-label">{label}</span>
        <span className="st-work-count">{count}</span>
      </button>
      {open ? (
        <div id={listId} className="st-work-list">
          {steps.map((step) => <WorkStepRow key={step.id} step={step} />)}
          {children}
        </div>
      ) : null}
    </div>
  );
}
