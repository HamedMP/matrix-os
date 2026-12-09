import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { RunCard } from "./RunCard.js";
import { groupRunsByComputer, type ComputerRunGroup } from "./run-copy.js";
import { StepList } from "./StepList.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

function RunTile({ run, actions }: { run: BrowserRun; actions: RunActions }) {
  const busy = actions.busyRunId === run.runId;
  return (
    <div className="sx-body">
      <RunCard run={run} busy={busy} onAction={actions.run} />
      {run.state === "waiting_approval" && run.approval
        ? <ApprovalCard approval={run.approval} computerName={run.computerName} busy={busy} onDecide={(decision) => actions.decide(run, decision)} />
        : null}
    </div>
  );
}

function ComputerGroup({ group, actions }: { group: ComputerRunGroup; actions: RunActions }) {
  return (
    <section aria-label={group.computerName} className="sx-body">
      <SectionHeader label={group.computerName} count={group.live.length} />
      <div className="sx-grid">{group.live.map((run) => <RunTile key={run.runId} run={run} actions={actions} />)}</div>
      {group.queued.length > 0 ? <SectionHeader label="Queue" count={group.queued.length} /> : null}
      {group.queued.length > 0 ? <div className="sx-grid">{group.queued.map((run) => <RunTile key={run.runId} run={run} actions={actions} />)}</div> : null}
    </section>
  );
}

function RunSteps({ client, run }: { client: BrowserRunsClient; run: BrowserRun }) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}`);
  return <><h2 className="sx-section-title">{run.title}</h2><StepList steps={steps.data?.steps ?? []} /></>;
}

/** Browser runs tab (Figma 84.15, 84.7): agents browsing in parallel as tiles grouped by computer, plus the queue. */
export function BrowserRunsView({ client }: { client: BrowserRunsClient }) {
  const runs = useSectionResource((signal) => client.list({ limit: 100 }, { signal }), "runs:all");
  const [selected, setSelected] = useState<string | null>(null);
  const actions = useRunActions(client, runs.reload, (_action, run) => setSelected(run.runId));
  const list = runs.data?.runs ?? [];
  const selectedRun = list.find((run) => run.runId === selected) ?? null;
  const subtitle = runs.data
    ? `${list.filter((run) => run.state === "browsing").length} browsing · ${list.filter((run) => run.state === "queued").length} queued`
    : undefined;

  let body;
  if (!runs.data) body = runs.status === "error" ? <SectionError title="Browser runs unavailable" onRetry={runs.reload} /> : <SectionLoading slow={runs.slow} label="Loading browser runs" />;
  else if (list.length === 0) body = <EmptyState icon={Globe} title="No agent is browsing" description="Agents open pages here when a task needs the web" />;
  else body = groupRunsByComputer(list).map((group) => <ComputerGroup key={group.computerId} group={group} actions={actions} />);

  return (
    <SectionPage icon={Globe} title="Browser runs" subtitle={subtitle} info="Agents browse in their own windows on each computer. Risky steps wait for you."
      testId="browser-runs-view" aside={selectedRun ? <RunSteps client={client} run={selectedRun} /> : undefined}>
      {runs.status === "error" && runs.data ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
      {actions.error ? <p role="alert" className="sx-meta">{actions.error}</p> : null}
      {body}
    </SectionPage>
  );
}
