import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserAgentAccess, BrowserRun } from "@matrix-os/contracts/browser-runs";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { ControlBar } from "./ControlBar.js";
import { cursorLabel, displayUrl, normalizeBrowserComputerId } from "./format.js";
import { LivePage } from "./LivePreview.js";
import { followedRun, hasActiveRun } from "./run-copy.js";
import { useAgentPanelRun } from "./run-focus.js";
import { StepList } from "./StepList.js";
import { useLiveRefresh, useRefreshHealth, BROWSER_RUNS_REFRESH_MS } from "./use-live-refresh.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

export interface AgentBrowserPanelProps {
  client: BrowserRunsClient;
  computerId: string;
  /** Promote to a full Browser tab (⌘↵). */
  onOpenInBrowser?: (url: string) => void;
  /** Opens the window the run drives after Take control. Without it Take control is hidden. */
  onOpenRunWindow?: (run: BrowserRun) => void;
  refreshMs?: number;
}

function FollowedRun({ client, run, actions, refreshMs, canTakeControl, accessState }: {
  client: BrowserRunsClient; run: BrowserRun; actions: RunActions; refreshMs: number; canTakeControl: boolean; accessState: BrowserAgentAccess["state"] | null;
}) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}:${run.revision}`);
  const [reviewing, setReviewing] = useState(false);
  const busy = actions.isBusy(run.runId);
  const list = steps.data?.steps ?? [];
  useLiveRefresh(run.state === "browsing", steps.reload, refreshMs);
  const onAction: typeof actions.run = (action, target) => {
    if (action === "review") setReviewing(true);
    else actions.run(action, target);
  };
  return (
    <>
      <span className="bu-panel-follow">Following {run.actorLabel}</span>
      <ControlBar run={run} busy={busy} onAction={onAction} canTakeControl={canTakeControl} accessState={accessState} />
      <div className="bu-panel-body">
        <div className="bu-urlbar">{displayUrl(run.url) ?? "about:blank"}</div>
        {reviewing && run.state === "waiting_approval" && run.approval ? (
          <ApprovalCard key={run.approval.approvalId} approval={run.approval} computerName={run.computerName} busy={busy}
            onDecide={(decision) => { setReviewing(false); actions.decide(run, decision); }}
            onTakeControl={canTakeControl ? () => { setReviewing(false); actions.run("take_control", run); } : undefined} />
        ) : null}
        <LivePage run={run} cursorLabel={cursorLabel(run, list)} />
        {run.state === "owner_control" ? (
          <p className="bu-caption">Hand back resumes from this page.</p>
        ) : null}
        <h3 className="bu-overline">Steps</h3>
        {steps.status === "error" && !steps.data ? <SectionError title="Steps unavailable" onRetry={steps.reload} /> : <StepList steps={list} />}
      </div>
    </>
  );
}

/**
 * The open Chat named its run to the panel (`null`: it has none active) and that run isn't on this computer's
 * list, so following "the active run here" would show another Chat's run. `undefined`: no Chat has spoken.
 */
function chatHasNoRunHere(requestedRunId: string | null | undefined, runs: readonly BrowserRun[]): boolean {
  if (requestedRunId === undefined) return false;
  return requestedRunId === null || !runs.some((run) => run.runId === requestedRunId);
}

/**
 * Right panel › Agent browser (Figma 84.1, 84.2, 84.3, 84.5, 84.17): follows the active run on this
 * computer. Control bar, URL, the live page with the agent's cursor, then the step trail. Closing the
 * panel never stops the run.
 */
export function AgentBrowserPanel({ client, computerId, onOpenInBrowser, onOpenRunWindow, refreshMs = BROWSER_RUNS_REFRESH_MS }: AgentBrowserPanelProps) {
  const scopedComputerId = normalizeBrowserComputerId(computerId) ?? computerId;
  const [pinned, setPinned] = useState<string | null>(null);
  // Chat's Review names a run (84.3); every Review, even of the same run, replaces a pin chosen here.
  const requested = useAgentPanelRun();
  const [seenRequest, setSeenRequest] = useState(requested);
  if (requested !== seenRequest) {
    setSeenRequest(requested);
    setPinned(null);
  }
  const runs = useSectionResource((signal) => client.list({ computerId: scopedComputerId, limit: 50 }, { signal }), `runs:${scopedComputerId}`);
  const access = useSectionResource((signal) => client.agentAccess.get({ computerId: scopedComputerId }, { signal }), `access:${scopedComputerId}`);
  const health = useRefreshHealth(runs.status, refreshMs);
  const reloadAll = () => { runs.reload(); access.reload(); };
  const actions = useRunActions(client, reloadAll, (action, target) => {
    if (action === "open" && (target.result?.url ?? target.url)) onOpenInBrowser?.(target.result?.url ?? target.url!);
    else setPinned(target.runId);
  }, { openRunWindow: onOpenRunWindow });
  const list = runs.data?.runs ?? [];
  const accessState = access.data?.state ?? null;
  useLiveRefresh(hasActiveRun(list) || health.failing || access.status === "error", reloadAll, health.intervalMs);
  const run = followedRun(list, pinned ?? requested?.runId ?? null, { accessState });

  if (!runs.data) {
    // The error stays up through each automatic retry (no flash back to a loading screen).
    return health.failing
      ? <SectionError title="Agent browser unavailable" onRetry={reloadAll} />
      : <SectionLoading slow={runs.slow} label="Loading agent browser" />;
  }
  // The open Chat said it has no active run, or its run is on another computer: show nothing of another Chat's
  // (Figma 84.6-84.8).
  if (!pinned && chatHasNoRunHere(requested?.runId, list)) {
    // Masked like the rest of the panel (session replay never records browser-runs surfaces).
    return <div className="ph-no-capture h-full"><EmptyState icon={Globe} title="No agent is browsing for this chat" description="When an agent in this chat opens a page, it shows here." /></div>;
  }
  if (!run) return <EmptyState icon={Globe} title="No agent is browsing" description="Agents open pages here when a task needs the web" />;
  return (
    <div className="bu-panel st-root ph-no-capture" data-testid="agent-browser-panel">
      {health.failing ? <SectionStaleBanner text="Showing the last update" onRetry={reloadAll} /> : null}
      {actions.error ? <p role="alert" className="bu-caption">{actions.error}</p> : null}
      <FollowedRun key={run.runId} client={client} run={run} actions={actions} refreshMs={refreshMs} canTakeControl={Boolean(onOpenRunWindow)} accessState={accessState} />
    </div>
  );
}
