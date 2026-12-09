import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { RunCard } from "./RunCard.js";
import { followedRun } from "./run-copy.js";
import { StepList } from "./StepList.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

export interface AgentBrowserPanelProps {
  client: BrowserRunsClient;
  computerId: string;
  /** Promote to a full Browser tab (⌘↵). */
  onOpenInBrowser?: (url: string) => void;
}

function FollowedRun({ client, run, actions }: { client: BrowserRunsClient; run: BrowserRun; actions: RunActions }) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}`);
  const busy = actions.busyRunId === run.runId;
  return (
    <>
      <RunCard run={run} busy={busy} onAction={actions.run} />
      {run.state === "waiting_approval" && run.approval
        ? <ApprovalCard approval={run.approval} computerName={run.computerName} busy={busy} onDecide={(decision) => actions.decide(run, decision)} />
        : null}
      <div className="sx-card" aria-label="Live view" data-testid="browser-live-view" style={{ minHeight: 160 }}>
        <span className="sx-meta">{run.state === "owner_control" ? "You have control · click and type here" : "Live view"}</span>
      </div>
      <h3 className="sx-section-title">Steps</h3>
      {steps.status === "error" && !steps.data ? <SectionError title="Steps unavailable" onRetry={steps.reload} /> : <StepList steps={steps.data?.steps ?? []} />}
    </>
  );
}

/** Right panel › Agent browser (Figma 84.1, 84.2, 84.4): follows the active run on this computer. */
export function AgentBrowserPanel({ client, computerId, onOpenInBrowser }: AgentBrowserPanelProps) {
  const [pinned, setPinned] = useState<string | null>(null);
  const runs = useSectionResource((signal) => client.list({ computerId, limit: 50 }, { signal }), `runs:${computerId}`);
  const actions = useRunActions(client, runs.reload, (action, target) => {
    if (action === "open" && target.result?.url) onOpenInBrowser?.(target.result.url);
    else setPinned(target.runId);
  });
  const run = followedRun(runs.data?.runs ?? [], pinned);

  if (!runs.data) {
    return runs.status === "error"
      ? <SectionError title="Agent browser unavailable" onRetry={runs.reload} />
      : <SectionLoading slow={runs.slow} label="Loading agent browser" />;
  }
  if (!run) return <EmptyState icon={Globe} title="No agent is browsing" description="Agents open pages here when a task needs the web" />;
  return (
    <div className="sx-body st-root" data-testid="agent-browser-panel" style={{ padding: "var(--studio-space-3)" }}>
      {runs.status === "error" ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
      {actions.error ? <p role="alert" className="sx-meta">{actions.error}</p> : null}
      <FollowedRun client={client} run={run} actions={actions} />
    </div>
  );
}
