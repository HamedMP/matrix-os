import { BookOpen, Camera, Check, CheckCheck, Circle, FileText, GitBranch, GitPullRequest, History, ListChecks, Loader, MessageSquare, X } from "lucide-react";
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
import { age, GOAL_STATE_STATUS, layerStateLine, money } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";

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
        <span className="mc-title">Resume elsewhere</span>
        <span className="sx-meta">Restores worktree, pages, and restarts agents.</span>
        <div className="sx-row-actions">
          {archive.resumeComputer ? (
            <Button tone="studio" size="sm" disabled={action.busy !== null}
              onClick={() => action.run("resume", () => client.capacity.resumeArchive({ jobComputerId: archive.jobComputerId, computerId: archive.resumeComputer!.computerId, clientRequestId: randomUUID() }), "Couldn't resume. The archive is unchanged.", onDone)}>
              Resume on {archive.resumeComputer.name}
            </Button>
          ) : <span className="sx-meta">No computer has room to resume yet.</span>}
          {archive.keptUntil ? (
            <Button tone="studio" variant="ghost" size="sm" disabled={action.busy !== null}
              onClick={() => action.run("keep", () => client.capacity.keepArchive({ jobComputerId: archive.jobComputerId }), "Couldn't change how long the archive is kept.", onDone)}>
              Keep forever
            </Button>
          ) : null}
          <InfoTip label="Resume restores the git bundle and agent pages on that computer; another computer can pick up the work, not only see the result." />
        </div>
        {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      </div>
    </>
  );
}

function DrawerBody({ client, detail, onOpenAgent, onMove, now, reload }: { client: AgentsMissionClient; detail: GoalDetail; onOpenAgent: (id: string) => void; onMove: (ids: string[]) => void; now: Date; reload: () => void }) {
  const { goal, stall, layers, findings, qa, children, sources, archive } = detail;
  const nudge = useMissionAction();
  const stalledChild = stall ? children.find((child) => child.label === stall.reason) ?? children[0] : undefined;
  const findingsByPr = (pr: number | null) => (pr === null ? 0 : findings.filter((finding) => finding.prNumber === pr).length);
  const severities = findings.reduce<Record<string, number>>((acc, finding) => ({ ...acc, [finding.severity]: (acc[finding.severity] ?? 0) + 1 }), {});
  return (
    <>
      {archive ? <ArchiveBlock client={client} archive={archive} onDone={reload} /> : null}
      {stall && stalledChild ? (
        <div className="mc-callout" role="status">
          <span className="mc-callout-title">Stalled {age(stall.since, now)} · {stall.reason}</span>
          <span>{stall.detail}</span>
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" disabled={nudge.busy !== null}
              onClick={() => nudge.run("nudge", () => client.pages.send({ lineageId: stalledChild.nodeId, text: "Are you blocked? Report your status or what you need.", refs: [], clientRequestId: randomUUID() }), "Couldn't nudge the agent.")}>
              Nudge
            </Button>
            {stall.moveToLabel ? <Button tone="studio" variant="secondary" size="sm" onClick={() => onMove([stalledChild.nodeId])}>Move to {stall.moveToLabel}…</Button> : null}
            <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenAgent(stalledChild.nodeId)}>Open pane</Button>
          </div>
          {nudge.error ? <span role="alert">{nudge.error}</span> : null}
        </div>
      ) : null}
      <div className="mc-block-head"><span>Spec</span><span>{goal.specChangedAt ? `changed ${age(goal.specChangedAt, now)} ago` : "—"}</span></div>
      <div className="mc-row"><FileText aria-hidden /><span className="mc-truncate sx-mono">{goal.specPath ?? "No spec linked"}</span></div>
      <div className="mc-block-head">
        <span>Layers · {goal.layersDone} of {goal.layersPlanned} merged</span>
        <span>{sources.layers.source === "github" ? "from GitHub" : "reported by agents"} · {age(sources.layers.observedAt, now)} ago</span>
      </div>
      {layers.length === 0 ? <span className="sx-meta">No layers yet</span> : <ul className="sx-list">{layers.map((layer) => <LayerRow key={layer.ordinal} layer={layer} findings={findingsByPr(layer.prNumber)} />)}</ul>}
      <div className="mc-block-head">
        <span>Open findings{findings.length ? ` · ${Object.entries(severities).map(([sev, n]) => `${n} ${sev}`).join(" · ")}` : ""}</span>
        <span>{sources.findings}</span>
      </div>
      {findings.length === 0 ? <span className="sx-meta">No findings</span> : (
        <ul className="sx-list">
          {findings.map((finding) => (
            <li key={`${finding.severity}:${finding.path ?? ""}:${finding.line ?? ""}:${finding.title}`} className="mc-row">
              <Pill tone={finding.severity === "P0" || finding.severity === "P1" ? "failed" : "needs-you"}>{finding.severity}</Pill>
              <span className="mc-truncate">
                {finding.title}{finding.path ? ` · ${finding.path.split("/").at(-1)}${finding.line ? `:${finding.line}` : ""}` : ""}{finding.prNumber ? ` · #${finding.prNumber}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="mc-block-head"><span>Visual QA</span><span>{sources.qa ? `${sources.qa.label} · ${age(sources.qa.at, now)} ago` : "not reported"}</span></div>
      <div className="mc-chips">
        {qa.map((entry) => (
          <Pill key={entry.surface} tone={entry.result === "pass" ? "done" : entry.result === "fail" ? "failed" : "neutral"}>
            {QA_LABEL[entry.surface]} {entry.result === "pass" ? "✓" : entry.result === "fail" ? "✗" : "—"}
          </Pill>
        ))}
      </div>
      <div className="mc-block-head"><span>Agents · {goal.agentCount}</span><span>{sources.agentsAt ? `reported by agents · ${age(sources.agentsAt, now)} ago` : "—"}</span></div>
      {children.length === 0 ? <span className="sx-meta">Nothing spawned yet</span> : (
        <ul className="sx-list">
          {children.map((child) => (
            <li key={child.nodeId}>
              <button type="button" className="mc-child" style={{ width: "100%" }} data-state={child.state} onClick={() => onOpenAgent(child.nodeId)}>
                <span className="mc-row"><Status status={CHILD_STATUS[child.state]} /><span className="mc-title">{child.label}</span><span className="mc-row-end">{CHILD_STATE_TEXT[child.state]}</span></span>
                <span className="mc-row sx-meta">
                  {isAgentMarkKind(child.harness) ? <AgentMark agent={child.harness} /> : null}
                  {[child.harness, child.placement, child.computerName].filter(Boolean).join(" · ")}
                </span>
                {child.lastLine ? <span className="mc-child-last">… {child.lastLine}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export interface GoalDrawerProps {
  client: AgentsMissionClient;
  goalId: string;
  onClose: () => void;
  onOpenAgent: (lineageId: string) => void;
  onMove: (nodeIds: string[]) => void;
  now?: Date;
}

/** Board › goal opened (Figma 85.2) and its job-computer archive (85.22): every block names its source and time. */
export function GoalDrawer({ client, goalId, onClose, onOpenAgent, onMove, now = new Date() }: GoalDrawerProps) {
  const detail = useSectionResource((signal) => client.goals.get({ goalId }, { signal }), `goal:${goalId}`);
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
      {detail.data ? <DrawerBody client={client} detail={detail.data} onOpenAgent={onOpenAgent} onMove={onMove} now={now} reload={detail.reload} /> : null}
      {detail.data && detail.status === "error" ? <span className="sx-meta" role="status"><Check aria-hidden size={12} /> Showing the last good copy</span> : null}
    </div>
  );
}
