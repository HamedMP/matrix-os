import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { BrowserRunStepsAside } from "../browser-runs/BrowserTabRun";
import type { ControlBarProps } from "../browser-runs/ControlBar";
import { OwnerControlSurface } from "../browser-runs/OwnerControlSurface";
import { useLiveFrame, type BrowserViewConnector } from "../browser-runs/use-live-frame";
import { AgentTabBanner } from "./AgentTabBanner";

export interface AgentRunViewProps {
  run: BrowserRun;
  client: BrowserRunsClient;
  /** `browser.stream.open` and the host's live-view socket; without them the screen is a placeholder. */
  openStream: BrowserRunsClient["openStream"];
  connect: BrowserViewConnector | undefined;
  onAction: NonNullable<ControlBarProps["onAction"]>;
  busy?: boolean;
}

/**
 * Figma 20.3 `3114:61836`: the window an agent run drives, as the Browser shows it where the page can't be
 * routed here (Electron Desktop): the agent banner (Observe / Take control / Hand back), the live screen, and
 * the steps column. In control, the screen is the owner-control surface; observing never sends input.
 */
export function AgentRunView({ run, client, openStream, connect, onAction, busy = false }: AgentRunViewProps) {
  const inControl = run.state === "owner_control";
  const frameUrl = useLiveFrame({ runId: run.runId, live: !inControl, openStream, connect });
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agent-run={run.runId}>
      <AgentTabBanner phase={run.phase} computerName={run.computerName} agentName={run.actorLabel} fromComputer={run.computerName} busy={busy}
        onTakeControl={() => onAction("take_control", run)} onHandBack={() => onAction("hand_back", run)} />
      <div className="flex min-h-0 flex-1">
        <div className="ph-no-capture min-w-0 flex-1 overflow-auto p-3">
          {inControl ? <OwnerControlSurface runId={run.runId} openStream={openStream} connect={connect} />
            : frameUrl ? <img className="bu-frame" src={frameUrl} alt={`${run.actorLabel}'s browser on ${run.computerName}`} />
              : <p className="bu-live-tile-empty">The agent's screen appears here</p>}
        </div>
        <BrowserRunStepsAside client={client} run={run} />
      </div>
    </div>
  );
}
