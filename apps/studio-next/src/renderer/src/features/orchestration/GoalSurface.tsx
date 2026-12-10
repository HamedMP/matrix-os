import type { GoalDetail } from "@matrix-os/contracts/agents-mission";
import { ArrowLeft, GitPullRequest, Minus, Pause, Plus, Target, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentMark, Button, cx, Dialog, EmptyState, FilterChip, Icon, IconButton, InfoTip, Input, PageTabs, Pill, type PillTone } from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { useRunCommand } from "@/shell/commands";
import { useGoals, useGoalsFeed } from "./data";
import { FIXTURE_CAPS, FIXTURE_NUDGES, FIXTURE_TIMELINE, type TimelineEvent } from "./fixtures";
import { budgetLabel, goalPill, HARNESS_LABEL, hoursLabel, parseCap, stepCap, totalAgents } from "./model";

type View = "overview" | "agents" | "timeline" | "results";
const FIXTURE = fixtureActive("figma");

/**
 * A goal's page (Figma 94.7 `3532:263392` timeline, 94.6 `3531:262853` limits, 94.5 Pause): header
 * with the state, Limits and Pause goal; Overview, Agents, Timeline and Results. Overview, Agents and
 * Results are the Board's real goal detail. The conductor's events, nudges, caps and pause have no
 * gateway route yet: those parts show the design FIXTURE only under `?fixture=figma`.
 */
export function GoalSurface({ tab }: SurfaceProps) {
  useGoalsFeed();
  const goalId = typeof tab.params.goalId === "string" ? tab.params.goalId : null;
  const entry = useGoals((state) => state.goals.find((goal) => goal.summary.id === goalId) ?? null);
  const status = useGoals((state) => state.status);
  const view: View = tab.params.view === "agents" || tab.params.view === "timeline" || tab.params.view === "results" ? tab.params.view : "overview";
  const setView = (next: View) => useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, view: next } });
  const [limits, setLimits] = useState(false);
  const runNamed = useRunCommand();
  const detail = entry?.detail ?? null;
  const title = detail?.goal.title ?? null;
  useEffect(() => {
    if (title && title !== tab.title) useWorkspace.getState().updateTab(tab.id, { title });
  }, [tab.id, tab.title, title]);
  if (!detail) {
    return <EmptyState className="m-auto" icon={Target} title={status === "loading" ? "Reading the goal" : "This goal isn't here"} description={status === "loading" ? "From your main computer's Board." : "It was archived, or your main computer didn't answer."} />;
  }
  const pill = goalPill(detail);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-7 pt-5 pb-12">
        <header className="flex items-center gap-3">
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => runNamed("agents.board")}>Board</Button>
          <h1 className="type-title m-0 min-w-0 truncate text-text-primary">{detail.goal.title}</h1>
          {FIXTURE ? (
            <span className="type-small inline-flex items-center gap-1.5 rounded-full border border-border-default px-2 py-0.5 text-text-primary">
              <AgentMark agent="pi" size={16} />
              Driven by Matrix orchestrator
            </span>
          ) : null}
          <Pill tone={pill.tone}>{pill.label}</Pill>
          <span className="flex-1" />
          <Button size="sm" variant="outline" onClick={() => setLimits(true)}>Limits</Button>
          <PauseGoal />
        </header>
        <PageTabs
          className="mt-4"
          label="Goal"
          value={view}
          onChange={setView}
          tabs={[
            { value: "overview", label: "Overview" },
            { value: "agents", label: "Agents", count: detail.children.length || detail.goal.agentCount },
            { value: "timeline", label: "Timeline" },
            { value: "results", label: "Results", count: detail.findings.length },
          ]}
        />
        <div className="mt-4">
          {view === "overview" ? <Overview detail={detail} /> : null}
          {view === "agents" ? <Agents detail={detail} /> : null}
          {view === "timeline" ? <Timeline goalId={detail.goal.id} /> : null}
          {view === "results" ? <Results detail={detail} /> : null}
        </div>
      </div>
      <LimitsDialog open={limits} onClose={() => setLimits(false)} detail={detail} />
    </div>
  );
}

function PauseGoal() {
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="outline" icon={Pause} disabled>Pause goal</Button>
      <InfoTip label="About pausing">Pausing a goal stops new spawns and sends. It needs the conductor, which isn't on this computer yet.</InfoTip>
    </span>
  );
}

const LAYER_TONE: Record<GoalDetail["layers"][number]["state"], { label: string; tone: PillTone }> = {
  planned: { label: "Planned", tone: "neutral" }, in_progress: { label: "Working", tone: "working" }, review: { label: "In review", tone: "info" },
  merged: { label: "Merged", tone: "done" }, abandoned: { label: "Dropped", tone: "neutral" },
};

function Overview({ detail }: { detail: GoalDetail }) {
  const plan = detail.plan;
  return (
    <div className="flex flex-col gap-5">
      {detail.context ? <p className="type-body m-0 text-text-muted">{detail.context}</p> : null}
      {detail.stall ? (
        <div className="flex flex-col gap-0.5 rounded-[10px] bg-tint-needs-you px-3 py-2.5">
          <span className="type-body-medium text-tint-text-needs-you">{`Stalled · ${detail.stall.reason}`}</span>
          <span className="type-small text-tint-text-needs-you">{detail.stall.detail}</span>
        </div>
      ) : null}
      {plan ? (
        <dl className="m-0 flex gap-6">
          <Metric label="Budget" value={budgetLabel(plan.stopAt.budgetMinor)} />
          <Metric label="At once" value={`≤ ${totalAgents(plan)} agents`} />
          <Metric label="Time" value={hoursLabel(plan.stopAt.maxHours)} />
          <Metric label="Needs you goes to" value={plan.needsYouRouting === "inbox_phone" ? "Activity + phone" : plan.needsYouRouting === "parent" ? "The parent agent" : "Activity"} />
        </dl>
      ) : null}
      <section aria-label="Layers" className="flex flex-col gap-2">
        <span className="type-overline text-text-faint">{`Layers · ${detail.goal.layersDone} of ${detail.goal.layersPlanned || detail.layers.length}`}</span>
        {detail.layers.length ? (
          <div className="overflow-hidden rounded-[12px] border border-border-default [&>*:last-child]:border-b-0">
            {detail.layers.map((layer) => (
              <div key={layer.ordinal} className="flex h-10 items-center gap-3 border-b border-border-default px-3">
                <span className="type-small w-4 text-text-faint">{layer.ordinal}</span>
                <span className="type-body min-w-0 flex-1 truncate text-text-primary">{layer.title}</span>
                {layer.prNumber ? <span className="type-small inline-flex items-center gap-1 text-text-muted"><Icon icon={GitPullRequest} size={12} />{`#${layer.prNumber}${layer.reviewScore !== null ? ` · ${layer.reviewScore}/5` : ""}`}</span> : null}
                <Pill tone={LAYER_TONE[layer.state].tone}>{LAYER_TONE[layer.state].label}</Pill>
              </div>
            ))}
          </div>
        ) : <span className="type-small text-text-muted">No layers reported yet.</span>}
      </section>
    </div>
  );
}

const CHILD_TONE: Record<GoalDetail["children"][number]["state"], { label: string; tone: PillTone }> = {
  working: { label: "Working", tone: "working" }, blocked: { label: "Needs you", tone: "needs-you" }, finished_unread: { label: "Finished", tone: "done" },
  failed: { label: "Failed", tone: "failed" }, done: { label: "Done", tone: "done" },
};

function Agents({ detail }: { detail: GoalDetail }) {
  if (!detail.children.length) return <span className="type-small text-text-muted">{detail.plan ? "No agents yet. Approve the plan to start them." : "No agents on this goal yet."}</span>;
  return (
    <div className="overflow-hidden rounded-[12px] border border-border-default [&>*:last-child]:border-b-0">
      {detail.children.map((child) => (
        <div key={child.nodeId} className="flex h-11 items-center gap-3 border-b border-border-default px-3">
          <AgentMark agent={child.harness} size={16} />
          <span className="type-body-medium w-40 truncate text-text-primary">{child.label}</span>
          <span className="type-small min-w-0 flex-1 truncate text-text-muted">{child.lastLine ?? ""}</span>
          <span className="type-caption shrink-0 text-text-faint">{[child.computerName, child.placement].filter(Boolean).join(" · ")}</span>
          <Pill tone={CHILD_TONE[child.state].tone}>{CHILD_TONE[child.state].label}</Pill>
        </div>
      ))}
    </div>
  );
}

function Results({ detail }: { detail: GoalDetail }) {
  return (
    <div className="flex flex-col gap-3">
      {detail.goal.prLine ? <span className="type-body inline-flex items-center gap-1.5 text-text-primary"><Icon icon={GitPullRequest} size={14} className="text-text-muted" />{detail.goal.prLine}</span> : null}
      {detail.findings.length ? (
        <div className="overflow-hidden rounded-[12px] border border-border-default [&>*:last-child]:border-b-0">
          {detail.findings.map((finding, index) => (
            <div key={`${finding.title}-${index}`} className="flex h-10 items-center gap-3 border-b border-border-default px-3">
              <Pill tone={finding.severity === "P0" || finding.severity === "P1" ? "failed" : "neutral"}>{finding.severity}</Pill>
              <span className="type-body min-w-0 flex-1 truncate text-text-primary">{finding.title}</span>
              {finding.path ? <span className="type-mono truncate text-text-muted">{`${finding.path}${finding.line ? `:${finding.line}` : ""}`}</span> : null}
            </div>
          ))}
        </div>
      ) : <span className="type-small text-text-muted">No findings. Reviews and checks land here.</span>}
    </div>
  );
}

type TimelineFilter = "all" | "conductor" | "nudges" | "questions" | "pr" | "limits";
const FILTERS: ReadonlyArray<{ id: TimelineFilter; label: string; match(event: TimelineEvent): boolean }> = [
  { id: "all", label: "All", match: () => true },
  { id: "conductor", label: "Conductor", match: (event) => event.actorKind === "conductor" },
  { id: "nudges", label: "Nudges", match: (event) => event.tag.startsWith("Nudge") },
  { id: "questions", label: "Questions", match: (event) => event.tag === "Question" },
  { id: "pr", label: "PR and CI", match: (event) => event.tag === "PR" || event.actorKind === "github" },
  { id: "limits", label: "Limits", match: (event) => event.tag === "Limit" },
];

/** 94.7: conductor events with filters, and today's nudges. FIXTURE until the goal event stream exists. */
function Timeline({ goalId }: { goalId: string }) {
  const [filter, setFilter] = useState<TimelineFilter>("all");
  if (!FIXTURE) {
    return (
      <EmptyState
        className="mt-10"
        icon={Zap}
        title="No conductor events yet"
        description="Nudges, spawns, questions and PR wake-ups for this goal show here once the conductor runs on your main computer."
      />
    );
  }
  const match = FILTERS.find((candidate) => candidate.id === filter)?.match;
  const shown = match ? FIXTURE_TIMELINE.filter(match) : FIXTURE_TIMELINE;
  return (
    <div className="flex items-start gap-5">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((candidate) => {
            const count = candidate.id === "all" ? 0 : FIXTURE_TIMELINE.filter(candidate.match).length;
            return <FilterChip key={candidate.id} label={count && (candidate.id === "nudges" || candidate.id === "questions") ? `${candidate.label} ${count}` : candidate.label} selected={filter === candidate.id} onClick={() => setFilter(candidate.id)} />;
          })}
        </div>
        <ol className="m-0 flex list-none flex-col overflow-hidden rounded-[12px] border border-border-default p-0">
          {shown.map((event) => (
            <li key={`${event.at}-${event.actor}-${event.text}`} className="flex h-[42px] items-center gap-3 border-b border-border-default px-3.5 last:border-b-0">
              <span className="type-mono w-10 shrink-0 text-text-faint">{event.at}</span>
              <span className="flex w-4 shrink-0 justify-center">{event.actorKind === "agent" ? <AgentMark agent={event.harness ?? "codex"} size={16} /> : event.actorKind === "orchestrator" ? <AgentMark agent="pi" size={16} /> : <Icon icon={event.actorKind === "github" ? GitPullRequest : Zap} size={14} className="text-text-muted" />}</span>
              <span className="type-body-medium shrink-0 text-text-primary">{event.actor}</span>
              <span className="type-body min-w-0 flex-1 truncate text-text-muted">{event.text}</span>
              {event.tag ? <Pill tone={event.tone}>{event.tag}</Pill> : null}
            </li>
          ))}
        </ol>
        <span className="type-small text-text-faint">Same stream as <span className="type-mono">{`matrix agents events --goal ${goalId.slice(0, 12)} --follow`}</span></span>
      </div>
      <aside aria-label="Nudges today" className="flex w-[300px] shrink-0 flex-col gap-2 rounded-[12px] border border-border-default p-3.5">
        <span className="type-body-medium flex items-center text-text-primary">Nudges today<span className="flex-1" /><InfoTip label="About nudges">The conductor nudges an idle agent at most 3 times a day. After that, it asks you.</InfoTip></span>
        {FIXTURE_NUDGES.map((row) => (
          <span key={row.agent} className="flex items-center gap-2">
            <AgentMark agent={row.harness} size={16} />
            <span className="type-body min-w-0 flex-1 truncate text-text-primary">{row.agent}</span>
            <span aria-hidden className="flex gap-0.5">{[0, 1, 2].map((index) => <span key={index} className={cx("size-1.5 rounded-full", index < row.used ? row.used >= 2 ? "bg-status-needs-you" : "bg-status-info" : "bg-border-strong")} />)}</span>
            <span className="type-small w-10 text-right text-text-muted">{`${row.used} of 3`}</span>
          </span>
        ))}
        <span className="type-small text-text-muted">After 3, it goes to Needs you.</span>
      </aside>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="type-caption text-text-muted">{label}</dt>
      <dd className="type-body-medium m-0 text-text-primary">{value}</dd>
    </div>
  );
}

/** 94.6: budget and caps. Reads the plan's cap; saving needs a limits route (gap), so Save stays off. */
function LimitsDialog({ open, onClose, detail }: { open: boolean; onClose(): void; detail: GoalDetail }) {
  const budget = detail.plan?.stopAt.budgetMinor ?? null;
  const [cap, setCap] = useState("");
  const [atOnce, setAtOnce] = useState(() => (FIXTURE ? FIXTURE_CAPS.atOnce : detail.plan ? Math.min(12, totalAgents(detail.plan)) : 6));
  const [depth, setDepth] = useState(FIXTURE ? FIXTURE_CAPS.depth : 2);
  const [spawns, setSpawns] = useState(FIXTURE_CAPS.spawnsPerMinute);
  const paused = detail.orchestration?.state === "paused";
  const parsed = cap.trim() ? parseCap(cap) : null;
  const spent = FIXTURE ? FIXTURE_CAPS.spentMinor : null;
  const pct = spent !== null && budget ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Limits · ${detail.goal.title}`}
      description="Hitting a limit pauses the goal. Nothing retries."
      width={480}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{paused ? "Keep paused" : "Close"}</Button>
          <span className="inline-flex items-center gap-1">
            <Button variant="primary" disabled>{paused ? "Save and resume" : "Save"}</Button>
            <InfoTip label="Why Save is off" side="top">Saving limits needs the goal-limits route on your main computer, which isn't there yet.</InfoTip>
          </span>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        {paused ? (
          <div className="type-body-medium flex items-center gap-2 rounded-md bg-tint-needs-you px-3 py-2 text-tint-text-needs-you">
            <Icon icon={Pause} size={14} />
            {/^paused\b/i.test(detail.goal.lastActivity) ? detail.goal.lastActivity : `Paused · ${detail.goal.lastActivity || "a limit was reached"}`}
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <span className="flex items-baseline">
            <span className="type-body-medium flex-1 text-text-primary">Budget</span>
            <span className="type-mono text-text-muted">{spent !== null && budget ? `$${(spent / 100).toFixed(2)} of $${budget / 100}` : budgetLabel(budget)}</span>
          </span>
          <span aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-sunken"><span className={cx("block h-full", pct >= 100 ? "bg-status-failed" : "bg-status-working")} style={{ width: `${pct}%` }} /></span>
          <span className="mt-1 flex items-center gap-3">
            <span className="type-small flex-1 text-text-muted">New cap</span>
            <Input aria-label="New cap" placeholder="$40" value={cap} invalid={Boolean(cap.trim()) && parsed === null} onChange={(event) => setCap(event.target.value)} className="w-[120px]" />
          </span>
        </div>
        <div className="overflow-hidden rounded-[10px] border border-border-default [&>*:last-child]:border-b-0">
          <Stepper label="Agents at once" max={12} value={atOnce} onChange={setAtOnce} />
          <Stepper label="Depth" max={4} value={depth} onChange={setDepth} />
          <Stepper label="Spawns a minute" max={6} value={spawns} onChange={setSpawns} />
        </div>
        <span className="type-small flex items-center gap-2 rounded-md bg-surface-sunken px-3 py-2 text-text-muted">
          <AgentMark agent="pi" size={16} />
          <span className="flex-1">{`Orchestrator: own Matrix AI lane · ${HARNESS_LABEL.pi}`}</span>
          <InfoTip label="About the orchestrator's cost" side="top">The orchestrator's own model use is billed to Matrix AI, apart from the goal's budget.</InfoTip>
        </span>
      </div>
    </Dialog>
  );
}

function Stepper({ label, max, value, onChange }: { label: string; max: number; value: number; onChange(next: number): void }) {
  return (
    <div className="flex items-center gap-3 border-b border-border-default px-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body text-text-primary">{label}</span>
        <span className="type-caption text-text-faint">{`max ${max}`}</span>
      </span>
      <span className="inline-flex items-center rounded-md border border-border-default">
        <IconButton icon={Minus} label={`Fewer: ${label}`} disabled={value <= 1} onClick={() => onChange(stepCap(value, -1, max))} />
        <span className="type-body-medium w-7 text-center text-text-primary" aria-live="polite">{value}</span>
        <IconButton icon={Plus} label={`More: ${label}`} disabled={value >= max} onClick={() => onChange(stepCap(value, 1, max))} />
      </span>
    </div>
  );
}
