import type { AgentsMissionClient } from "@matrix-os/client";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

const QA_LABEL = { web_desktop: "Web Desktop", electron: "Electron", web_canvas: "Web Canvas", mobile: "Mobile" } as const;
const CHILD_STATUS = { working: "working", blocked: "needs-you", finished_unread: "done", failed: "failed", done: "done" } as const;

export interface GoalDrawerProps {
  client: AgentsMissionClient;
  goalId: string;
  onOpenAgent: (lineageId: string) => void;
  onMove: (nodeId: string) => void;
}

/** Board › goal opened (Figma 85.2): stall banner, layers, findings, visual QA and child agents, each with its source. */
export function GoalDrawer({ client, goalId, onOpenAgent, onMove }: GoalDrawerProps) {
  const detail = useSectionResource((signal) => client.goals.get({ goalId }, { signal }), `goal:${goalId}`);
  if (detail.status === "loading" && !detail.data) return <SectionLoading slow={detail.slow} label="Loading goal" />;
  if (!detail.data) return <SectionError title="Goal unavailable" onRetry={detail.reload} />;
  const { goal, stall, layers, findings, qa, children } = detail.data;
  const firstChild = children[0];
  return (
    <div className="sx-body" data-testid="goal-drawer">
      <h2 className="sx-section-title">{goal.title}</h2>
      <span className="sx-meta">{goal.stamp.source === "github" ? "from GitHub" : "reported by agents"} · {goal.lastActivity}</span>
      {stall ? (
        <div className="sx-banner" role="status">
          <span>{goal.lastActivity}</span>
          <span className="sx-spacer" />
          <Button tone="studio" variant="ghost" size="sm" disabled>Nudge</Button>
          {firstChild ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onMove(firstChild.nodeId)}>Move…</Button> : null}
          {firstChild ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpenAgent(firstChild.nodeId)}>Open pane</Button> : null}
        </div>
      ) : null}
      <h3 className="sx-section-title">Layers</h3>
      {layers.length === 0 ? <span className="sx-meta">No layers yet</span> : (
        <ul className="sx-list">
          {layers.map((layer) => (
            <li key={layer.ordinal} className="sx-list-row">
              <span>{layer.title}</span>
              <span className="sx-meta">{layer.prNumber ? `#${layer.prNumber}` : "—"} · {layer.reviewScore === null ? "—" : `${layer.reviewScore}/5`} · CI {layer.ci === "unknown" ? "—" : layer.ci}</span>
              <span className="sx-spacer" />
              <Pill tone={layer.state === "merged" ? "done" : layer.state === "review" ? "info" : "neutral"}>{layer.state.replace("_", " ")}</Pill>
            </li>
          ))}
        </ul>
      )}
      <h3 className="sx-section-title">Findings</h3>
      {findings.length === 0 ? <span className="sx-meta">No findings</span> : (
        <ul className="sx-list">
          {findings.map((finding) => (
            <li key={`${finding.severity}:${finding.path ?? ""}:${finding.line ?? ""}:${finding.title}`} className="sx-list-row">
              <Pill tone={finding.severity === "P0" || finding.severity === "P1" ? "failed" : "neutral"}>{finding.severity}</Pill>
              <span>{finding.title}</span>
              <span className="sx-meta sx-mono">{finding.path ? `${finding.path.split("/").at(-1)}:${finding.line ?? ""}` : ""}</span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="sx-section-title">Visual QA</h3>
      <ul className="sx-list">
        {qa.map((entry) => (
          <li key={entry.surface} className="sx-list-row">
            <span>{QA_LABEL[entry.surface]}</span>
            <span className="sx-spacer" />
            <Pill tone={entry.result === "pass" ? "done" : entry.result === "fail" ? "failed" : "neutral"}>{entry.result === "not_reported" ? "QA not reported" : `QA ${entry.result}`}</Pill>
          </li>
        ))}
      </ul>
      <h3 className="sx-section-title">Agents</h3>
      {children.length === 0 ? <span className="sx-meta">Nothing spawned yet</span> : (
        <ul className="sx-list">
          {children.map((child) => (
            <li key={child.nodeId}>
              <button type="button" className="sx-card sx-choice" style={{ width: "100%", flexDirection: "row", alignItems: "center" }} onClick={() => onOpenAgent(child.nodeId)}>
                <Status status={CHILD_STATUS[child.state]} />
                <span>{child.label} · {child.harness}</span>
                <span className="sx-meta">{child.computerName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
