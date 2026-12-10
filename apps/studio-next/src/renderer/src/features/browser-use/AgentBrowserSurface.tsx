import { Globe, Lock, Server } from "lucide-react";
import { useState } from "react";
import { EmptyState, Icon, ViaChip } from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { useRun, useRunSteps, type RunRef } from "./data";
import { navigateRun } from "./navigate";
import { displayRunUrl, isActive } from "./model";
import { ApprovalCard, ControlBanner, LiveWindow, StepList } from "./parts";

/**
 * An agent drives a Browser tab (Figma 20.3 `3114:61836`, 84.4 `3276:206450`): the control banner
 * (Observe / Take control, or You have control · Hand back / Stop), the URL with the computer it routes
 * through, the live window, and the agent's actions on the right. Real data: `browser.runs.get/steps`.
 */
export function AgentBrowserSurface({ tab }: SurfaceProps) {
  const runId = typeof tab.params.runId === "string" ? tab.params.runId : null;
  const ref = useRun(tab.computer, runId);
  if (!ref) {
    return <EmptyState className="m-auto" icon={Globe} title="This run isn't here" description="It ended or its computer is out of reach. Its chat keeps the result." />;
  }
  return <AgentBrowser refRun={ref} />;
}

function controlSince(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function AgentBrowser({ refRun }: { refRun: RunRef }) {
  const steps = useRunSteps(refRun);
  const [observing, setObserving] = useState(true);
  const { run } = refRun;
  const url = displayRunUrl(run.url ?? run.result?.url ?? null);
  const owner = run.state === "owner_control";
  const since = controlSince(run.controlSince);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ControlBanner refRun={refRun} navigate={navigateRun} wide observing={observing} onObserve={() => setObserving((value) => !value)} />
      <div className="flex h-[43px] shrink-0 items-center gap-2 border-b border-border-default px-3">
        <span className="flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-md bg-surface-sunken px-2.5">
          <Icon icon={Lock} size={14} className="shrink-0 text-text-muted" />
          <span className="type-body min-w-0 flex-1 truncate text-text-primary">{url ?? "Waiting for the first page"}</span>
          <ViaChip icon={Server} label={`${run.computerName} · Agents profile`} />
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-auto p-6 ${owner ? "ring-2 ring-status-info ring-inset" : ""}`}>
          {observing || owner ? <LiveWindow refRun={refRun} steps={steps} height={320} large /> : (
            <EmptyState className="m-auto" icon={Globe} title="Live view hidden" description="The agent keeps working. Observe shows its window again." />
          )}
        </div>
        <aside aria-label="Agent actions" className="flex w-[324px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-border-default p-3">
          {run.approval && (run.state === "waiting_approval" || run.state === "handoff") ? <ApprovalCard refRun={refRun} navigate={navigateRun} compact /> : null}
          <StepList steps={steps} title={owner ? "Steps" : "Agent actions"} />
          <p className="type-small m-0 text-text-muted">
            {owner
              ? `Control since ${since ?? "now"} · this window only`
              : isActive(run) ? "Live view · Take control pauses the agent." : run.result?.summary ?? run.reason ?? "This run has ended."}
          </p>
          {owner ? <p className="type-small m-0 -mt-2 text-text-faint">Hand back resumes from this page.</p> : null}
        </aside>
      </div>
    </div>
  );
}
