"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  browserDecisionButtons,
  browserRunView,
  browserStepText,
  sortBrowserRuns,
  type MobileBrowserRun,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { ScreenHeader } from "./WebMobileSettingsScreens";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { controlBrowserRun, decideBrowserStep, listBrowserRuns, readBrowserRun, readBrowserSteps } from "./web-mobile-reach";

const runsKey = (computerId: string) => ["web-mobile-browser-runs", computerId] as const;
const runKey = (computerId: string, runId: string) => ["web-mobile-browser-run", computerId, runId] as const;

/**
 * M16.1 watch a run, M16.2 approve a risky step, M16.3 take control / hand back
 * and M16.6 run finished, on Web Mobile. The live view stream (M16.0) is not
 * built yet; the run shows its last step and its steps.
 */
function WebBrowserRun({ home, runId, onBack }: { home: StudioComputer; runId: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const run = useQuery({ queryKey: runKey(home.id, runId), queryFn: () => readBrowserRun(home, runId), refetchInterval: 5_000 });
  const steps = useQuery({ queryKey: ["web-mobile-browser-steps", home.id, runId], queryFn: () => readBrowserSteps(home, runId), refetchInterval: 5_000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: () => Promise<MobileBrowserRun>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      queryClient.setQueryData(runKey(home.id, runId), await action());
      void queryClient.invalidateQueries({ queryKey: runsKey(home.id) });
    } catch (cause: unknown) {
      console.warn("[web-mobile] browser run action failed", cause instanceof Error ? cause.name : typeof cause);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  if (!run.data) {
    return (
      <div className="flex flex-1 flex-col">
        <ScreenHeader title="Browser run" back="Browser runs" onBack={onBack} />
        {run.error ? <p role="alert" className="px-4 text-sm">Couldn&apos;t load this run.</p> : null}
      </div>
    );
  }
  const current = run.data;
  const view = browserRunView(current);
  return (
    // ph-no-capture: runs show pages, fields and URLs; never in session replay.
    <div className="ph-no-capture flex flex-1 flex-col gap-3 overflow-y-auto pb-4">
      <ScreenHeader title={view.title} back="Browser runs" subtitle={view.subtitle} onBack={onBack} />
      <div className="flex items-center justify-between px-4 text-sm">
        <span className="font-medium">{view.status}</span>
        {view.lastStep ? <span className="truncate pl-3 text-muted-foreground">{view.lastStep}</span> : null}
      </div>
      {view.reason ? <p className="px-4 text-sm text-muted-foreground">{view.reason}</p> : null}
      {view.approval && current.approval ? (
        <section aria-label={view.approval.title} className="mx-4 flex flex-col gap-2 rounded-[14px] bg-warning/10 p-3">
          <h2 className="font-semibold">{view.approval.title}</h2>
          <p className="text-xs text-muted-foreground">{view.approval.where}</p>
          {view.approval.amount ? <p className="text-lg font-semibold">{view.approval.amount}</p> : null}
          {view.approval.why ? <p className="text-sm">{`The agent says: ${view.approval.why}`}</p> : null}
          {view.approval.fields.map((field) => <p key={field.label} className="font-mono text-xs">{`${field.label}: ${field.value}`}</p>)}
          <div className="flex flex-wrap gap-2">
            {browserDecisionButtons(current.approval.riskClass).map((button) => (
              <Button
                key={button.decision}
                variant={button.decision === "allow_once" ? "default" : "secondary"}
                className="min-h-11"
                disabled={busy}
                onClick={() => void act(() => decideBrowserStep(home, current.runId, current.approval!.approvalId, button.decision), "Couldn't send your answer. Try again.")}
              >
                {button.label}
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      {view.result ? (
        <section aria-label="Result" className="mx-4 rounded-[14px] border border-border p-3">
          <h2 className="font-semibold">{view.result.headline}</h2>
          {view.result.detail ? <p className="text-sm">{view.result.detail}</p> : null}
          <p className="text-sm text-muted-foreground">{view.result.summary}</p>
        </section>
      ) : null}
      <div className="flex gap-2 px-4">
        {view.canTakeControl ? <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void act(() => controlBrowserRun(home, current, "takeControl"), "Couldn't take control. Try again.")}>Take control</Button> : null}
        {view.canHandBack ? <Button className="min-h-11" disabled={busy} onClick={() => void act(() => controlBrowserRun(home, current, "handBack"), "Couldn't hand back. Try again.")}>Hand back</Button> : null}
        {view.canStop ? <Button variant="ghost" className="min-h-11 text-destructive" disabled={busy} onClick={() => void act(() => controlBrowserRun(home, current, "stop"), "Couldn't stop the run. Try again.")}>Stop</Button> : null}
      </div>
      {error ? <p role="alert" className="px-4 text-sm text-destructive">{error}</p> : null}
      {steps.data && steps.data.length > 0 ? (
        <ol aria-label="Steps" className="flex flex-col px-4">
          {steps.data.map((step) => (
            <li key={step.seq} className={`flex min-h-9 items-center justify-between text-sm ${step.state === "failed" ? "text-destructive" : ""}`}>
              <span className="truncate">{browserStepText(step)}</span>
              {step.state === "needs_you" ? <span className="text-xs text-warning">Needs you</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** More › Browser runs on Web Mobile: what agents are doing on the web, the ones that need you first. */
export function WebBrowserRuns({ home, onBack }: { home: StudioComputer; onBack: () => void }) {
  const runs = useQuery({
    queryKey: runsKey(home.id),
    queryFn: () => listBrowserRuns(home),
    refetchInterval: 10_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [open, setOpen] = useState<string | null>(null);
  if (open) return <WebBrowserRun home={home} runId={open} onBack={() => setOpen(null)} />;
  const sorted = runs.data ? sortBrowserRuns(runs.data) : null;
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title="Browser runs" back="More" onBack={onBack} />
      {runs.error ? <p role="alert" className="px-4 text-sm">{runs.error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to see browser runs.` : "Couldn't load browser runs."}</p> : null}
      {sorted && sorted.length === 0 ? <p className="px-4 py-6 text-sm text-muted-foreground">No browser runs yet. When an agent uses the web, it shows here.</p> : null}
      {sorted ? (
        <div className="flex flex-col">
          {sorted.map((run) => {
            const view = browserRunView(run);
            return (
              <button key={run.runId} type="button" onClick={() => setOpen(run.runId)} className="flex min-h-[64px] flex-col justify-center border-b border-border px-4 text-left">
                <span className="text-base">{view.title}</span>
                <span className="text-xs text-muted-foreground">{`${view.status} · ${run.actorLabel} · ${run.computerName}`}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
