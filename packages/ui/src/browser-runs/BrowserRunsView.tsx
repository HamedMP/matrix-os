import { useContext, useMemo, useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { ACTIVE_BROWSER_RUN_STATES, type BrowserAgentAccess, type BrowserRun } from "@matrix-os/contracts/browser-runs";

import { EmptyState } from "../studio/shell/EmptyState.js";
import { StudioComputerOrderContext } from "../studio/shell/sidebar-computer-order.js";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { LiveTile } from "./LiveTile.js";
import { OwnerControlSurface } from "./OwnerControlSurface.js";
import { useLiveFrame } from "./use-live-frame.js";
import { useBrowserViewConnector } from "./view-connector.js";
import { RunCard } from "./RunCard.js";
import { groupRunsByComputer, hasActiveRun, type ComputerRunGroup } from "./run-copy.js";
import { groupCapacityLine, normalizeBrowserComputerId } from "./format.js";
import { useFocusedBrowserRun } from "./run-focus.js";
import { StepList } from "./StepList.js";
import { BROWSER_RUNS_REFRESH_MS, useLiveRefresh, useRefreshHealth } from "./use-live-refresh.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

/** Runs whose window an agent holds; only these stream. */
const WATCHABLE = new Set<BrowserRun["state"]>(["browsing", "waiting_approval", "handoff", "owner_control"]);
/** Tiles that stream at once (the gateway allows 8 viewers per owner; the run card's view needs one). */
const MAX_STREAMING_TILES = 6;
/** Bounded page walk shared by BrowserRunsView and useBrowserRunsCount so tiles and counts never diverge. */
export const MAX_BROWSER_RUN_PAGES = 10;

export async function loadBrowserRuns(
  client: BrowserRunsClient,
  computerId: string | undefined,
  signal: AbortSignal,
): Promise<{ runs: BrowserRun[]; truncated: boolean }> {
  const runs: BrowserRun[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_BROWSER_RUN_PAGES; page += 1) {
    if (signal.aborted) return { runs, truncated: true };
    const response = await client.list(
      { ...(computerId ? { computerId } : {}), ...(cursor ? { cursor } : {}), limit: 100 },
      { signal },
    );
    runs.push(...response.runs);
    const next = response.nextCursor;
    if (!next) return { runs, truncated: false };
    if (seenCursors.has(next)) return { runs, truncated: true };
    seenCursors.add(next);
    cursor = next;
  }
  return { runs, truncated: true };
}

function StreamingTile({ run, live, openStream, onOpen }: { run: BrowserRun; live: boolean; openStream: BrowserRunsClient["openStream"]; onOpen: (run: BrowserRun) => void }) {
  const connect = useBrowserViewConnector();
  const frameUrl = useLiveFrame({ runId: run.runId, live, openStream, connect });
  return <LiveTile run={run} frameUrl={frameUrl} onOpen={onOpen} />;
}

function ComputerGroup({ group, access, streaming, openStream, onOpen }: {
  group: ComputerRunGroup; access?: BrowserAgentAccess; streaming: ReadonlySet<string>; openStream: BrowserRunsClient["openStream"]; onOpen: (run: BrowserRun) => void;
}) {
  return (
    <section aria-label={group.computerName} className="bu-group">
      <header className="bu-group-head">
        <h2>{group.computerName}</h2>
        <span className="bu-caption">{groupCapacityLine(group, access)}</span>
      </header>
      <div className="bu-grid">
        {[...group.live, ...group.queued].map((run) => (
          <StreamingTile key={run.runId} run={run} live={streaming.has(run.runId)} openStream={openStream} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

export interface BrowserRunsGroupsProps {
  runs: readonly BrowserRun[];
  accessById: ReadonlyMap<string, BrowserAgentAccess>;
  openStream?: BrowserRunsClient["openStream"];
  onSelect: (run: BrowserRun) => void;
}

/**
 * Figma 84.15 computer-grouped live tiles and footer note. Shared by the standalone Browser runs tab and
 * embedded hosts (Agents › Running under its Browsers filter).
 */
export function BrowserRunsGroups({ runs, accessById, openStream, onSelect }: BrowserRunsGroupsProps) {
  const computerOrder = useContext(StudioComputerOrderContext);
  const streaming = new Set(runs.filter((run) => WATCHABLE.has(run.state)).slice(0, MAX_STREAMING_TILES).map((run) => run.runId));
  return (
    <>
      {groupRunsByComputer(runs, computerOrder).map((group) => (
        <ComputerGroup key={group.computerId} group={group} access={accessById.get(group.computerId)} streaming={streaming} openStream={openStream} onOpen={onSelect} />
      ))}
      <p className="bu-caption">Isolated windows per child · click to watch.</p>
    </>
  );
}

function SelectedRun({ client, run, actions, canTakeControl, openStream }: {
  client: BrowserRunsClient; run: BrowserRun; actions: RunActions; canTakeControl: boolean; openStream: BrowserRunsClient["openStream"];
}) {
  const connect = useBrowserViewConnector();
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}`);
  const busy = actions.isBusy(run.runId);
  return (
    <div className="bu-selected-run ph-no-capture">
      <RunCard run={run} busy={busy} onAction={actions.run} omit={["watch", "review", "open", "retry", "steps", "wake"]} canTakeControl={canTakeControl} />
      {run.state === "waiting_approval" && run.approval ? (
        <ApprovalCard key={run.approval.approvalId} approval={run.approval} computerName={run.computerName} busy={busy}
          onDecide={(decision) => actions.decide(run, decision)} onTakeControl={canTakeControl ? () => actions.run("take_control", run) : undefined} />
      ) : null}
      {run.state === "owner_control" ? <OwnerControlSurface runId={run.runId} openStream={openStream} connect={connect} /> : null}
      <h3 className="bu-overline">Steps</h3>
      <StepList steps={steps.data?.steps ?? []} />
    </div>
  );
}

export interface BrowserRunsViewProps {
  client: BrowserRunsClient;
  /** Optional computer filter (raw runtime slots like "primary" normalize to "computer:primary"). */
  computerId?: string | null;
  /** Omit the outer SectionPage header when embedded inside Agents › Running (Figma 84.15). */
  embedded?: boolean;
  /** Restrict tiles and selected aside to active (non-terminal) runs. */
  activeOnly?: boolean;
  /** Opens the window the run drives after Take control. Without it Take control is hidden. */
  onOpenRunWindow?: (run: BrowserRun) => void;
  refreshMs?: number;
}

/**
 * Browser runs (Figma 84.15): agents browsing in parallel, as live tiles grouped by computer with the
 * queue after the live windows. Selecting a tile shows its card, any approval and the step trail. WS-4's
 * Running view mounts the same tiles under its "Browsers" filter via `embedded`.
 */
export function BrowserRunsView({ client, computerId, embedded = false, activeOnly = false, onOpenRunWindow, refreshMs = BROWSER_RUNS_REFRESH_MS }: BrowserRunsViewProps) {
  const scopedComputerId = normalizeBrowserComputerId(computerId);
  const runs = useSectionResource(
    (signal) => loadBrowserRuns(client, scopedComputerId, signal),
    `runs:${scopedComputerId ?? "all"}`,
  );
  const health = useRefreshHealth(runs.status, refreshMs);
  const access = useSectionResource((signal) => client.agentAccess.list({ signal }), "access:all");
  // A Watch or Steps from Chat selects its run, here or in an already-open tab.
  const focused = useFocusedBrowserRun();
  const [selected, setSelected] = useState<string | null>(focused);
  const [seenFocus, setSeenFocus] = useState(focused);
  if (focused !== seenFocus) {
    setSeenFocus(focused);
    setSelected(focused);
  }
  const actions = useRunActions(client, runs.reload, (_action, run) => setSelected(run.runId), { openRunWindow: onOpenRunWindow });
  const rawList = runs.data?.runs ?? [];
  const scopedList = scopedComputerId ? rawList.filter((run) => run.computerId === scopedComputerId) : rawList;
  const list = activeOnly ? scopedList.filter((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state)) : scopedList;
  useLiveRefresh(hasActiveRun(list) || health.failing, runs.reload, health.intervalMs);
  const selectedRun = list.find((run) => run.runId === selected) ?? null;
  const accessById = new Map((access.data?.computers ?? []).map((row) => [normalizeBrowserComputerId(row.computerId) ?? row.computerId, row]));
  // Stable per client, so a refresh doesn't reconnect every tile.
  const openStream = useMemo(() => client.openStream?.bind(client), [client]);
  const subtitle = runs.data
    ? `${list.filter((run) => run.state === "browsing").length} browsing · ${list.filter((run) => run.state === "queued").length} queued`
    : undefined;

  let body;
  // The error stays up through each automatic retry (no flash back to a loading screen).
  if (!runs.data) body = health.failing ? <SectionError title="Browser runs unavailable" onRetry={runs.reload} /> : <SectionLoading slow={runs.slow} label="Loading browser runs" />;
  else if (list.length === 0) body = <EmptyState icon={Globe} title="No agent is browsing" description="Agents open pages here when a task needs the web" />;
  else {
    body = <BrowserRunsGroups runs={list} accessById={accessById} openStream={openStream} onSelect={(run) => setSelected(run.runId)} />;
  }

  const aside = selectedRun
    ? <SelectedRun key={selectedRun.runId} client={client} run={selectedRun} actions={actions} canTakeControl={Boolean(onOpenRunWindow)} openStream={openStream} />
    : undefined;

  if (embedded) {
    return (
      <div className="bu-embedded-page st-root ph-no-capture" data-testid="browser-runs-embedded">
        <div className="bu-embedded-main">
          {health.failing && runs.data ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
          {actions.error ? <p role="alert" className="bu-caption">{actions.error}</p> : null}
          {body}
        </div>
        {aside ? <aside className="sx-aside">{aside}</aside> : null}
      </div>
    );
  }

  return (
    <div className="ph-no-capture bu-contents" data-testid="browser-runs-masked">
      <SectionPage icon={Globe} title="Browser runs" subtitle={subtitle} info="Agents browse in their own windows on each computer. Risky steps wait for you."
        testId="browser-runs-view" aside={aside}>
        {health.failing && runs.data ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
        {actions.error ? <p role="alert" className="bu-caption">{actions.error}</p> : null}
        {body}
      </SectionPage>
    </div>
  );
}
