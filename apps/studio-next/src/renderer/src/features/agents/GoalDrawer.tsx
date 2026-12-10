import { Check, CheckCheck, Circle, FileText, GitPullRequestArrow, LoaderCircle, Maximize2, X } from "lucide-react";
import { openGoalTab } from "@/features/orchestration/open";
import { useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { AgentMark, Button, cx, Icon, IconButton, Pill, StatusGlyph, TerminalCard } from "@matrix-os/studio-ui";
import { ago, since, type NodeEntry } from "./running-model";
import { GOAL_STATUS, placements, workerTask, type MixHarness } from "./board-model";
import { getGoal, goalCreateMessage, type FleetTile, type GoalDetailView, type GoalPlanView } from "./board-data";
import { FIXTURE_DETAIL } from "./board-fixtures";
import { agentsFixture, type AgentsActivity } from "./data";
import { openAgentTerminal } from "./RunningTab";

const QA_LABEL = { web_desktop: "Web Desktop", electron: "Electron", web_canvas: "Web Canvas", mobile: "Mobile" } as const;
const ROUTING = { inbox: "Activity", inbox_phone: "Activity and phone", parent: "the parent agent" } as const;
const NUDGE = "Status check from Matrix: you have had no progress for a while. Reply with what you need, or continue.";

/** Opened goal (85.2 `3315:281487`): stall, spec, layers, findings, QA, agents; a new goal shows its plan to approve. */
export function GoalDrawer({ goalId, activity, fleet, onClose }: { goalId: string; activity: AgentsActivity; fleet: readonly FleetTile[]; onClose(): void }) {
  const client = useClient();
  const fixture = agentsFixture() === "figma";
  const [detail, setDetail] = useState<GoalDetailView | null>(fixture ? FIXTURE_DETAIL : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (fixture) return;
    const abort = new AbortController();
    setDetail(null);
    setError(null);
    getGoal(goalId, abort.signal).then(setDetail).catch((failure: unknown) => {
      if (abort.signal.aborted) return;
      console.warn("[agents] goal detail unavailable", failure instanceof Error ? failure.name : "UnknownError");
      setError(goalCreateMessage(failure));
    });
    return () => abort.abort();
  }, [goalId, fixture]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const goalNodes = activity.nodes.filter((entry) => entry.node.labels.goal === goalId && !entry.node.archived);
  const findNode = (name: string): NodeEntry | undefined => activity.nodes.find((entry) => entry.node.name === name || entry.node.id === name);
  const ctx = () => shellContext(client);

  const nudge = async (entry: NodeEntry) => {
    setBusy(true);
    try {
      await client.computer(entry.slot).agents.nodes.send({ nodeId: entry.node.id, text: NUDGE });
      ctx().notify({ tone: "success", title: `Nudged ${entry.node.name}` });
    } catch (failure: unknown) {
      console.warn("[agents] nudge failed", failure instanceof Error ? failure.name : "UnknownError");
      ctx().notify({ tone: "error", title: "Couldn't nudge", body: "Try again in a moment." });
    } finally {
      setBusy(false);
    }
  };

  const start = async (plan: GoalPlanView) => {
    if (!detail) return;
    setBusy(true);
    const slotOf = (computerId: string) => fleet.find((tile) => tile.computerId === computerId || tile.slot === computerId)?.slot ?? "primary";
    const mix = plan.agentMix.filter((entry): entry is { harness: MixHarness; count: number } => entry.harness !== "shell");
    const placed = placements(goalId, { title: detail.goal.title, computerIds: plan.computerIds.map(slotOf), agentMix: mix, ...(plan.specPath ? { specPath: plan.specPath } : {}) });
    const results = await Promise.allSettled(placed.map((placement, index) => client.computer(placement.computer).agents.spawn({
      target: "tab", harness: placement.harness, name: placement.name, labels: placement.labels, task: workerTask({ title: detail.goal.title, computerIds: [], agentMix: [], ...(plan.specPath ? { specPath: plan.specPath } : {}) }, index, placed.length),
      background: true, lifetime: "outlive", keep: true, pinSide: false, clientRequestId: `goal_${goalId.replaceAll("-", "").slice(0, 40)}_${index}`,
    })));
    const failed = results.filter((result) => result.status === "rejected").length;
    ctx().notify(failed
      ? { tone: "error", title: `${placed.length - failed} of ${placed.length} agents started`, body: "Some computers didn't answer. Start again to retry the rest." }
      : { tone: "success", title: `${placed.length} agents started`, body: detail.goal.title });
    await activity.reload();
    setBusy(false);
  };

  const stalled = detail?.stall ? findNode(detail.stall.reason) : undefined;

  return (
    <aside aria-label="Goal" className="absolute inset-y-0 right-0 z-10 flex w-[480px] flex-col border-l border-border-default bg-surface-base shadow-[var(--shadow-float)] animate-rise-in">
      {/* 85.2: the context line starts under the status dot, not under the title. */}
      <header className="flex shrink-0 flex-col gap-1.5 px-5 pt-5">
        <div className="flex items-center gap-2">
          {detail ? <StatusGlyph status={GOAL_STATUS[detail.goal.state]} /> : null}
          <h2 className="type-title m-0 min-w-0 flex-1 truncate text-text-primary">{detail?.goal.title ?? (error ? "Goal" : "")}</h2>
          {detail ? <IconButton icon={Maximize2} label="Open goal page" onClick={() => { openGoalTab(detail.goal.id, detail.goal.title); onClose(); }} /> : null}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        {detail ? <span className="type-small truncate text-text-muted">{detail.context}</span> : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6">
        {error ? <p role="alert" className="type-body m-0 text-tint-text-failed">{error}</p> : null}
        {detail ? (
          <div className="flex flex-col gap-0.5">
            {detail.stall ? (
              <div className="mb-2 flex flex-col gap-1 rounded-lg bg-tint-needs-you px-3 py-3">
                <span className="type-body-medium text-tint-text-needs-you">Stalled {ago(detail.stall.since, new Date())} · {detail.stall.reason}</span>
                <span className="type-small text-tint-text-needs-you">{detail.stall.detail}</span>
                {stalled ? (
                  <span className="mt-2 flex gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void nudge(stalled)}>Nudge</Button>
                    <Button size="sm" variant="ghost" onClick={() => openAgentTerminal(client, { slot: stalled.slot, workspaceId: stalled.node.workspaceId, tabId: stalled.node.tabId, title: stalled.node.name })}>Open pane</Button>
                  </span>
                ) : null}
              </div>
            ) : null}
            {detail.plan && !goalNodes.length ? <PlanCard plan={detail.plan} fleet={fleet} busy={busy} onStart={() => void start(detail.plan!)} /> : null}
            {detail.goal.specPath ? (
              <Section title="Spec" meta={detail.goal.specChangedAt ? `changed ${since(detail.goal.specChangedAt)}` : undefined}>
                <Line icon={FileText} text={detail.goal.specPath} />
              </Section>
            ) : null}
            <Section title={`Layers · ${detail.goal.layersDone} of ${detail.goal.layersPlanned} merged`} meta={detail.layers.length ? `from GitHub · ${since(detail.sources.layers.observedAt)}` : undefined}>
              {detail.layers.length ? detail.layers.map((layer) => (
                <Line key={layer.ordinal} icon={layer.state === "merged" ? CheckCheck : layer.state === "review" ? GitPullRequestArrow : layer.state === "in_progress" ? LoaderCircle : Circle}
                  text={`${layer.title}${layer.prNumber ? ` · #${layer.prNumber}` : ""}`}
                  meta={layer.state === "merged" ? "merged" : layer.state === "planned" ? "not started" : `${layer.reviewScore ?? "—"}/5 · CI ${layer.ci === "pass" ? "✓" : layer.ci === "fail" ? "✗" : "…"}`} />
              )) : <span className="type-small text-text-muted">No layers yet.</span>}
            </Section>
            {detail.findings.length ? (
              <Section title={`Open findings · ${detail.goal.findingsLine ?? detail.findings.length}`} meta={detail.sources.findings}>
                {detail.findings.map((finding, index) => (
                  <span key={index} className="flex h-8 items-center gap-2">
                    <Pill tone={finding.severity === "P0" || finding.severity === "P1" ? "failed" : "needs-you"}>{finding.severity}</Pill>
                    <span className="type-small truncate text-text-primary">{finding.title}{finding.prNumber ? ` · #${finding.prNumber}` : ""}</span>
                  </span>
                ))}
              </Section>
            ) : null}
            {detail.qa.length ? (
              <Section title="Visual QA" meta={detail.sources.qa ? `${detail.sources.qa.label} · ${since(detail.sources.qa.at)}` : undefined}>
                <span className="flex flex-wrap gap-1.5">
                  {detail.qa.map((qa) => <Pill key={qa.surface} tone={qa.result === "pass" ? "done" : qa.result === "fail" ? "failed" : "neutral"}>{QA_LABEL[qa.surface]} {qa.result === "pass" ? "✓" : qa.result === "fail" ? "✗" : "—"}</Pill>)}
                </span>
              </Section>
            ) : null}
            <Section title={`Agents · ${detail.children.length || goalNodes.length}`} meta={detail.sources.agentsAt && (detail.children.length || goalNodes.length) ? `reported by agents · ${since(detail.sources.agentsAt)}` : undefined}>
              <div className="flex flex-col gap-2">
                {detail.children.map((child) => {
                  const node = findNode(child.nodeId);
                  return (
                    <TerminalCard key={child.nodeId} title={child.label}
                      status={child.state === "blocked" ? "needs-you" : child.state === "working" ? "working" : child.state === "failed" ? "failed" : "done"}
                      meta={child.state === "blocked" ? "Needs you" : child.state === "finished_unread" ? "Done" : undefined}
                      mark={<AgentMark agent={child.harness} />} where={[child.harness, child.placement, child.computerName].filter(Boolean).join(" · ")}
                      {...(child.lastLine ? { lastLine: `… ${child.lastLine}` } : {})}
                      onSelect={node ? () => openAgentTerminal(client, { slot: node.slot, workspaceId: node.node.workspaceId, tabId: node.node.tabId, title: node.node.name }) : undefined} />
                  );
                })}
                {!detail.children.length ? goalNodes.map((entry) => (
                  <TerminalCard key={entry.node.id} title={entry.node.name} status={entry.node.agentStatus === "blocked" ? "needs-you" : entry.node.state === "failed" ? "failed" : entry.node.state === "finished" ? "done" : "working"}
                    mark={<AgentMark agent={entry.node.harness ?? "shell"} />} where={`${entry.node.harness ?? "shell"} · ${fleet.find((tile) => tile.slot === entry.slot)?.name ?? entry.slot}`}
                    {...(entry.node.statusMessage ? { lastLine: `› ${entry.node.statusMessage}` } : {})}
                    onSelect={() => openAgentTerminal(client, { slot: entry.slot, workspaceId: entry.node.workspaceId, tabId: entry.node.tabId, title: entry.node.name })} />
                )) : null}
                {!detail.children.length && !goalNodes.length ? <span className="type-small text-text-muted">No agents yet.</span> : null}
              </div>
            </Section>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function PlanCard({ plan, fleet, busy, onStart }: { plan: GoalPlanView; fleet: readonly FleetTile[]; busy: boolean; onStart(): void }) {
  const total = plan.agentMix.reduce((sum, entry) => sum + entry.count, 0);
  const names = plan.computerIds.map((id) => fleet.find((tile) => tile.computerId === id || tile.slot === id)?.name ?? id);
  const stop = [plan.stopAt.budgetMinor ? `$${(plan.stopAt.budgetMinor / 100).toFixed(0)}` : null, plan.stopAt.maxHours ? `${plan.stopAt.maxHours} h` : null].filter(Boolean).join(" or ");
  return (
    <div className="mb-2 flex flex-col gap-2 rounded-lg border border-status-info px-4 py-3">
      <span className="type-body-medium text-text-primary">Plan · {total} {total === 1 ? "agent" : "agents"} on {names.length} {names.length === 1 ? "computer" : "computers"}</span>
      <span className="flex flex-wrap gap-1.5">
        {plan.agentMix.map((entry) => (
          <span key={entry.harness} className="type-small flex items-center gap-1.5 rounded-md bg-surface-sunken px-2 py-1 text-text-primary">
            <AgentMark agent={entry.harness} />{entry.harness} ×{entry.count}
          </span>
        ))}
      </span>
      <span className="type-small text-text-muted">Runs on {names.join(", ")}. Questions go to {ROUTING[plan.needsYouRouting]}.{stop ? ` Stops at ${stop}.` : ""}</span>
      <span className="mt-1 flex items-center gap-2">
        <Button size="sm" variant="primary" icon={Check} disabled={busy} onClick={onStart}>{busy ? "Starting…" : `Approve and start ${total}`}</Button>
        <span className={cx("type-caption text-text-faint")}>Each agent gets its own terminal.</span>
      </span>
    </div>
  );
}

function Section({ title, meta, children }: { title: string; meta?: string | undefined; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="m-0 flex h-6 items-center justify-between gap-2">
        <span className="type-small-medium text-text-muted">{title}</span>
        {meta ? <span className="type-caption truncate text-text-faint">{meta}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function Line({ icon, text, meta }: { icon: Parameters<typeof Icon>[0]["icon"]; text: string; meta?: string }) {
  return (
    <span className="flex h-8 items-center gap-2">
      <Icon icon={icon} size={14} className="shrink-0 text-text-muted" />
      <span className="type-small min-w-0 flex-1 truncate text-text-primary">{text}</span>
      {meta ? <span className="type-caption shrink-0 text-text-faint">{meta}</span> : null}
    </span>
  );
}
