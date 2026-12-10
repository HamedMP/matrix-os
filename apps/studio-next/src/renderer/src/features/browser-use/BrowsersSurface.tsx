import type { BrowserAgentAccess } from "@matrix-os/contracts/browser-runs";
import { Globe } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AgentMark, cx, EmptyState, FilterChip, Pill } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useAllRuns, runsClient, useRunSteps, type RunRef } from "./data";
import { fixtureAccess } from "./fixtures";
import { openAgentTab } from "./navigate";
import { actorAgent, capacityLine, displayRunUrl, groupByComputer, isActive, runCopy, cursorLabel, type ComputerRunGroup } from "./model";

type Show = "live" | "all";

/**
 * Agents browsing in parallel (Figma 84.15 `3283:211915`): tiles by computer with each computer's
 * window capacity, queued runs after the live ones. Click a tile to watch. Real data on every computer.
 */
export function BrowsersSurface(_props: SurfaceProps) {
  const { runs, status } = useAllRuns();
  const access = useAgentAccess();
  const [show, setShow] = useState<Show>("live");
  const shown = useMemo(() => (show === "live" ? runs.filter((ref) => isActive(ref.run) || ref.run.state === "done") : runs), [runs, show]);
  const groups = useMemo(() => groupByComputer(shown), [shown]);
  const live = runs.filter((ref) => isActive(ref.run)).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-10">
      <header className="flex items-center gap-1.5">
        <h1 className="type-title m-0 mr-2 text-text-primary">Running</h1>
        <FilterChip variant="tag" label={`Browsers ${live}`} selected={show === "live"} onClick={() => setShow("live")} />
        <FilterChip variant="tag" label={`All runs ${runs.length}`} selected={show === "all"} onClick={() => setShow("all")} />
      </header>
      {groups.length === 0 ? (
        <EmptyState
          className="mt-24 self-center"
          icon={Globe}
          title={status === "error" ? "Couldn't read browser runs" : status === "loading" ? "Looking for browser runs" : "No agent is browsing"}
          description={status === "error" ? "Your computers didn't answer. This retries on its own." : "When agents open pages, each window shows here by computer."}
        />
      ) : groups.map((group) => <Group key={`${group.slot}|${group.computerId}`} group={group} access={access.get(group.computerId)} />)}
      {groups.length ? <p className="type-small mt-5 mb-0 text-text-faint">Isolated windows per agent · click to watch.</p> : null}
    </div>
  );
}

function Group({ group, access }: { group: ComputerRunGroup; access: BrowserAgentAccess | undefined }) {
  const refs = [...group.live, ...group.queued].map((run) => ({ run, slot: group.slot }));
  return (
    <section aria-label={group.computerName} className="mt-[14px] flex flex-col gap-2">
      <h2 className="type-body-medium m-0 flex items-baseline gap-2 text-text-primary">
        {group.computerName}
        <span className="type-small font-normal text-text-faint">{capacityLine(group, access)}</span>
      </h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,340px))] gap-3">
        {refs.map((ref) => <Tile key={ref.run.runId} refRun={ref} />)}
      </div>
    </section>
  );
}

function Tile({ refRun }: { refRun: RunRef }) {
  const { run } = refRun;
  const copy = runCopy(run);
  const steps = useRunSteps(run.state === "browsing" ? refRun : null);
  const label = cursorLabel(run, steps);
  const queued = run.state === "queued";
  const url = displayRunUrl(run.url ?? run.result?.url ?? null);
  const foot = queued ? "Queued next" : run.state === "done" ? run.result?.summary ?? copy.line : copy.line;
  return (
    <button
      type="button"
      onClick={() => openAgentTab(refRun)}
      className={cx("flex h-[252px] flex-col overflow-hidden rounded-[12px] border bg-surface-base text-left hover:bg-surface-hover", copy.attention ? "border-status-needs-you" : "border-border-default")}
    >
      <span className="flex h-9 shrink-0 items-center gap-2 border-b border-border-default px-2.5">
        <AgentMark agent={actorAgent(run)} size={16} />
        <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{`${run.actorLabel} · ${run.title.replace(/^Browsing\s+/i, "")}`}</span>
        <Pill tone={copy.tone}>{copy.pill}</Pill>
      </span>
      <span className="flex min-h-0 flex-1 flex-col gap-2 bg-surface-sunken p-3">
        {queued || !copy.live ? <span className="type-small m-auto text-text-faint">{queued ? "Starts when a window frees" : copy.pill}</span> : (
          <>
            {url ? <span className="type-mono truncate text-text-muted">{url}</span> : null}
            <span className="relative grid h-[60px] grid-cols-3 gap-2">
              {[0, 1, 2].map((index) => <span key={index} aria-hidden className={cx("rounded-md border bg-surface-base", index === 1 && label ? "border-dashed border-status-info" : "border-border-default")} />)}
            </span>
          </>
        )}
      </span>
      <span className="flex h-7 shrink-0 items-center gap-2 border-t border-border-default px-2.5">
        <span className="type-caption min-w-0 flex-1 truncate text-text-muted">{foot}</span>
        <span className="type-caption shrink-0 text-text-faint">{run.computerName}</span>
      </span>
    </button>
  );
}

/** Each computer's windows and cap (`browser.agentAccess.list`), for the capacity line. */
function useAgentAccess(): Map<string, BrowserAgentAccess> {
  const client = useClient();
  const [rows, setRows] = useState<BrowserAgentAccess[]>(() => (fixtureActive("figma") ? fixtureAccess() : []));
  useEffect(() => {
    if (fixtureActive("figma")) return undefined;
    let cancelled = false;
    runsClient(client, "primary").agentAccess.list({ signal: AbortSignal.timeout(8_000) }).then(
      (result) => { if (!cancelled) setRows(result.computers); },
      (error: unknown) => console.warn("[browser-use] agent access unavailable", error instanceof Error ? error.name : "UnknownError"),
    );
    return () => { cancelled = true; };
  }, [client]);
  return useMemo(() => new Map(rows.map((row) => [row.computerId, row])), [rows]);
}
