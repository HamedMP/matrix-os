import { useState, type ReactNode } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { useFocusedBrowserRun } from "../browser-runs/run-focus";
import type { BrowserViewConnector } from "../browser-runs/use-live-frame";
import { AgentRunView } from "./AgentRunView";
import { useBrowserTabRuns } from "./use-browser-tab-runs";

/**
 * 84.4 / 20.3 where the page can't be routed here (Electron Desktop): after Take control names a run
 * (`focusBrowserRun`), the Browser shows that run's window through the live view, until the owner goes back
 * to their tabs. The owner's tabs stay mounted underneath (their pages aren't closed); `children(covered)`
 * lets the host make them inactive, so native page views don't draw over the run. Finished runs, other runs
 * and no named run leave the Browser as it was.
 */
export function FollowedRunGate({ client, openStream, connect, children }: {
  client: BrowserRunsClient | null;
  openStream: BrowserRunsClient["openStream"];
  connect: BrowserViewConnector | undefined;
  children: (covered: boolean) => ReactNode;
}) {
  const focused = useFocusedBrowserRun();
  const tabRuns = useBrowserTabRuns(client);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const followed = tabRuns.runFor(null);
  const run = focused && followed && followed.run.runId === focused && dismissed !== focused ? followed : null;
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className={run ? "hidden" : "flex h-full min-h-0 flex-col"} aria-hidden={run ? true : undefined}>{children(run !== null)}</div>
      {run ? (
        <div className="flex h-full min-h-0 flex-col" data-followed-run={run.run.runId}>
          <div className="flex shrink-0 items-center px-3 py-1.5">
            <button type="button" className="text-[12px] font-medium underline-offset-2 hover:underline" onClick={() => setDismissed(run.run.runId)}>
              Back to your tabs
            </button>
          </div>
          <AgentRunView run={run.run} client={run.client} openStream={openStream} connect={connect} onAction={run.onAction} />
        </div>
      ) : null}
    </div>
  );
}
