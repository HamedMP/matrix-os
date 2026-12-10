import { BookOpen, Camera, Check, CheckCheck, Circle, FileText, GitBranch, GitPullRequest, History, ListChecks, Loader, MessageSquare, X } from "lucide-react";
import { studioHost } from "../studio/registry/studio-host.js";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { GoalArchive, GoalDetail, GoalLayer } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { age, ago, GOAL_STATE_STATUS, layerStateLine, money } from "./board-model.js";
import { GoalPlan, type PlanComputer } from "./GoalPlan.js";
import { useMissionAction } from "./use-mission-action.js";
import { useLiveRefresh } from "./use-live-refresh.js";

const QA_LABEL = { web_desktop: "Web Desktop", electron: "Electron", web_canvas: "Web Canvas", mobile: "Mobile" } as const;
const CHILD_STATUS = { working: "working", blocked: "needs-you", finished_unread: "done", failed: "failed", done: "done" } as const;
const CHILD_STATE_TEXT = { working: "Working", blocked: "Needs you", finished_unread: "Finished · not picked up", failed: "Failed", done: "Done" } as const;
const LAYER_ICON = { merged: CheckCheck, review: GitPullRequest, in_progress: Loader, planned: Circle, abandoned: X } as const;
const ARCHIVE_ICON = { bundle: GitBranch, logs: History, tests: ListChecks, screenshots: Camera, lessons: BookOpen, pages: MessageSquare } as const;

function LayerRow({ layer, findings }: { layer: GoalLayer; findings: number }) {
  const Icon = LAYER_ICON[layer.state];
  return (
    <li className="mc-row">
      <Icon aria-hidden />
      <span className="mc-truncate">{layer.title}{layer.prNumber ? ` · #${layer.prNumber}` : ""}</span>
      <span className="mc-row-end">{layerStateLine(layer, findings)}</span>
    </li>
  );
}

function ArchiveBlock({ client, archive, onDone }: { client: AgentsMissionClient; archive: GoalArchive; onDone: () => void }) {
  const action = useMissionAction();
  const keptUntil = archive.keptUntil ? new Date(archive.keptUntil).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "forever";
  return (
    <>
      <div className="mc-callout" data-tone="done" role="status">
        <span className="mc-callout-title">{archive.jobLabel} done · {money(archive.costMinor)} / {money(archive.budgetMinor)}</span>
        <span>{archive.outcome}</span>
      </div>
      <div className="mc-block-head"><span>Archive · {archive.jobLabel}</span><span>kept until {keptUntil}</span></div>
      <ul className="sx-list">
        {archive.items.map((item) => {
          const Icon = ARCHIVE_ICON[item.kind];
          return <li key={item.kind} className="mc-row"><Icon aria-hidden /><span className="mc-truncate">{item.label}</span><span className="mc-row-end">{item.size}</span></li>;
        })}
      </ul>
      <div className="mc-option">
        <span className="mc-title">{archive.allocationOnly ? "Allocation receipt" : "Resume elsewhere"}</span>
        {!archive.allocationOnly && <span className="sx-meta">Restores worktree, pages, and restarts agents.</span>}
        <div className="sx-row-actions">
          {archive.resumeComputer ? (
            <Button tone="studio" size="sm" disabled={action.busy !== null}
              onClick={() => action.run("resume", () => client.capacity.resumeArchive({ jobComputerId: archive.jobComputerId, computerId: archive.resumeComputer!.computerId, clientRequestId: randomUUID() }), "Couldn't resume. The archive is unchanged.", onDone)}>
              Resume on {archive.resumeComputer.name}
            </Button>
          ) : !archive.allocationOnly && <span className="sx-meta">No computer has room to resume yet.</span>}
          {archive.keptUntil ? (
            <Button tone="studio" variant="ghost" size="sm" disabled={action.busy !== null}
              onClick={() => action.run("keep", () => client.capacity.keepArchive({ jobComputerId: archive.jobComputerId }), "Couldn't change how long the archive is kept.", onDone)}>
              Keep forever
            </Button>
          ) : null}
          {!archive.allocationOnly && <InfoTip label="Resume restores the git bundle and agent pages on that computer; another computer can pick up the work, not only see the result." />}
        </div>
        {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      </div>
    </>
  );
}

type OpenAgent = (id: string) => void;

function StallCallout({ client, stall, child, now, onOpenAgent, onMove }: {
  client: AgentsMissionClient; stall: NonNullable<GoalDetail["stall"]>; child: GoalDetail["children"][number]; now: Date; onOpenAgent: OpenAgent; onMove: (ids: string[]) => void;
}) {
  const nudge = useMissionAction();
  return (
    <div className="mc-callout" role="status">
      <span className="mc-callout-title">Stalled {age(stall.since, now)} · {stall.reason}</span>
      <span>{stall.detail}</span>
      <div className="sx-row-actions">
        <Button tone="studio" size="sm" disabled={nudge.busy !== null}
          onClick={() => nudge.run("nudge", () => client.pages.send({ lineageId: child.nodeId, text: "Are you blocked? Report your status or what you need.", refs: [], clientRequestId: randomUUID() }), "Couldn't nudge the agent.")}>
          Nudge
        </Button>
        {stall.moveToLabel ? <Button tone="studio" variant="secondary" size="sm" onClick={() => onMove([child.nodeId])}>Move to {stall.moveToLabel}…</Button> : null}
        <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenAgent(child.nodeId)}>Open pane</Button>
      </div>
      {nudge.error ? <span role="alert">{nudge.error}</span> : null}
    </div>
  );
}

function findingText(finding: GoalDetail["findings"][number]): string {
  const where = finding.path ? ` · ${finding.path.split("/").at(-1)}${finding.line ? `:${finding.line}` : ""}` : "";
  return `${finding.title}${where}${finding.prNumber ? ` · #${finding.prNumber}` : ""}`;
}

function FindingsBlock({ findings, source }: { findings: GoalDetail["findings"]; source: string }) {
  const severities = new Map<string, number>();
  for (const finding of findings) severities.set(finding.severity, (severities.get(finding.severity) ?? 0) + 1);
  const summary = [...severities].map(([sev, n]) => `${n} ${sev}`).join(" · ");
  return (
    <>
      <div className="mc-block-head"><span>Open findings{summary ? ` · ${summary}` : ""}</span><span>{source}</span></div>
      {findings.length === 0 ? <span className="sx-meta">No findings</span> : (
        <ul className="sx-list">
          {findings.map((finding) => (
            <li key={`${finding.severity}:${finding.path ?? ""}:${finding.line ?? ""}:${finding.title}`} className="mc-row">
              <Pill tone={finding.severity === "P0" || finding.severity === "P1" ? "failed" : "needs-you"}>{finding.severity}</Pill>
              <span className="mc-truncate">{findingText(finding)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const QA_TONE = { pass: "done", fail: "failed", not_reported: "neutral" } as const;
const QA_MARK = { pass: "✓", fail: "✗", not_reported: "—" } as const;

function ChildRow({ child, onOpenAgent }: { child: GoalDetail["children"][number]; onOpenAgent: OpenAgent }) {
  return (
    <li className="ph-no-capture">
      <button type="button" className="mc-child" style={{ width: "100%" }} data-state={child.state} onClick={() => onOpenAgent(child.nodeId)}>
        <span className="mc-row"><Status status={CHILD_STATUS[child.state]} /><span className="mc-title">{child.label}</span><span className="mc-row-end">{CHILD_STATE_TEXT[child.state]}</span></span>
        <span className="mc-row sx-meta">
          {isAgentMarkKind(child.harness) ? <AgentMark agent={child.harness} /> : null}
          {[child.harness, child.placement, child.computerName].filter(Boolean).join(" · ")}
        </span>
        {child.lastLine ? <span className="mc-child-last">… {child.lastLine}</span> : null}
      </button>
    </li>
  );
}

function sinceText(prefix: string, at: string | null, now: Date): string {
  return at ? `${prefix} · ${ago(at, now)}` : "—";
}

function DrawerBody({ computers, client, detail, onOpenAgent, onMove, now, reload }: { client: AgentsMissionClient; detail: GoalDetail; computers?: readonly PlanComputer[]; onOpenAgent: OpenAgent; onMove: (ids: string[]) => void; now: Date; reload: () => void }) {
  const { goal, stall, layers, findings, qa, children, sources, archive } = detail;
  // Nudge and Move only target the agent the stall names; no match hides them.
  const stalledChild = stall ? children.find((child) => child.label === stall.reason) : undefined;
  const findingsByPr = (pr: number | null) => (pr === null ? 0 : findings.filter((finding) => finding.prNumber === pr).length);
  return (
    <>
      {/* GoalPlan shows its details only while they need the owner, and keeps Pause all goals reachable (85.2). */}
      {detail.plan && !archive && <GoalPlan computers={computers} key={goal.id + ":" + goal.revision} detail={detail} client={client} reload={reload} />}
      {archive ? <ArchiveBlock client={client} archive={archive} onDone={reload} /> : null}
      {stall && stalledChild ? <StallCallout client={client} stall={stall} child={stalledChild} now={now} onOpenAgent={onOpenAgent} onMove={onMove} /> : null}
      <div className="mc-block-head"><span>Spec</span><span>{goal.specChangedAt ? `changed ${ago(goal.specChangedAt, now)}` : "—"}</span></div>
      <div className="mc-row"><FileText aria-hidden />{goal.specPath ? <span className="mc-truncate sx-mono" title={goal.specPath}>{goal.specPath}</span> : <span className="mc-truncate">No spec linked</span>}
        {/* Open only when the persisted plan proves which computer holds this exact spec (imported goals have no plan). */}
        {goal.specPath && detail.plan?.specComputerId && detail.plan.specPath === goal.specPath && studioHost.host.openFile ? (
          <><span className="sx-spacer" /><Button tone="studio" variant="ghost" size="sm" aria-label="Open spec"
            onClick={() => studioHost.host.openFile?.(detail.plan!.specComputerId!, goal.specPath!)}>Open</Button></>
        ) : null}</div>
      <div className="mc-block-head">
        <span>{goal.layersPlanned > 0 ? `Layers · ${goal.layersDone} of ${goal.layersPlanned} merged` : "Layers"}</span>
        <span>{sinceText(sources.layers.source === "github" ? "from GitHub" : "reported by agents", sources.layers.observedAt, now)}</span>
      </div>
      {layers.length === 0 ? <span className="sx-meta">No layers yet</span> : <ul className="sx-list">{layers.map((layer) => <LayerRow key={layer.ordinal} layer={layer} findings={findingsByPr(layer.prNumber)} />)}</ul>}
      <FindingsBlock findings={findings} source={sources.findings} />
      <div className="mc-block-head"><span>Visual QA</span><span>{sources.qa ? sinceText(sources.qa.label, sources.qa.at, now) : "not reported"}</span></div>
      <div className="mc-chips">{qa.map((entry) => <Pill key={entry.surface} tone={QA_TONE[entry.result]}>{QA_LABEL[entry.surface]} {QA_MARK[entry.result]}</Pill>)}</div>
      <div className="mc-block-head"><span>Agents · {goal.agentCount}</span><span>{sinceText("reported by agents", sources.agentsAt, now)}</span></div>
      {children.length === 0 ? <span className="sx-meta">Nothing spawned yet</span> : <ul className="sx-list">{children.map((child) => <ChildRow key={child.nodeId} child={child} onOpenAgent={onOpenAgent} />)}</ul>}
    </>
  );
}

const jobStatus = {
  requested: "Requested", approved: "Approved", provisioning: "Setting up", running: "Running",
  draining: "Finishing work", archiving: "Saving the archive", verified: "Archive verified", destroying: "Shutting down",
  destroyed: "Shut down", archive_failed: "Archive failed", failed: "Failed",
};

export interface GoalDrawerProps {
  computers?: readonly PlanComputer[];
  jobs?: readonly import("@matrix-os/contracts/agents-mission").JobComputer[];
  client: AgentsMissionClient;
  goalId: string;
  onClose: () => void;
  onOpenAgent: (lineageId: string) => void;
  onMove: (nodeIds: string[]) => void;
  now?: Date;
}

/** Board › goal opened (Figma 85.2) and its job-computer archive (85.22): every block names its source and time. */
export function GoalDrawer({ computers, jobs, client, goalId, onClose, onOpenAgent, onMove, now = new Date() }: GoalDrawerProps) {
  const detail = useSectionResource((signal) => client.goals.get({ goalId }, { signal }), `goal:${goalId}`);
  useLiveRefresh(detail.reload, { intervalMs: 10_000, failing: detail.status === "error", busy: detail.status === "loading" });
  const goal = detail.data?.goal;
  return (
    <div className="mc-drawer" data-testid="goal-drawer">
      <div className="mc-drawer-head">
        {goal ? <Status status={GOAL_STATE_STATUS[goal.state]} /> : null}
        <h2 className="mc-drawer-title">{goal?.title ?? "Goal"}</h2>
        <Button tone="studio" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X aria-hidden size={14} /></Button>
      </div>
      {detail.data ? <span className="sx-meta">{detail.data.archive ? `${detail.data.archive.jobLabel} archived · destroyed ${new Date(detail.data.archive.destroyedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : detail.data.context}</span> : null}
      {detail.status === "loading" && !detail.data ? <SectionLoading slow={detail.slow} label="Loading goal" /> : null}
      {!detail.data && detail.status === "error" ? <SectionError title="Goal unavailable" onRetry={detail.reload} /> : null}
      {detail.data ? <DrawerBody computers={computers} client={client} detail={detail.data} onOpenAgent={onOpenAgent} onMove={onMove} now={now} reload={detail.reload} /> : null}
      {detail.data && detail.status === "error" ? <span className="sx-meta" role="status"><Check aria-hidden size={12} /> Showing the last good copy</span> : null}
      {/* Job computers (85.21) sit after the goal's own blocks so the 85.2 header stays: title, context, stall. */}
      {jobs && jobs.length > 0 && <div role="status">{jobs.map(job => <p key={job.id} className="mc-row"><strong>{job.label}</strong> · {jobStatus[job.state]}</p>)}</div>}
    </div>
  );
}
