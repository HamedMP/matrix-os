import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { displayUrl } from "./format.js";
import { LIVE_VIEW_UNAVAILABLE } from "./LivePreview.js";
import { runCardCopy } from "./run-copy.js";

function tilePill(run: BrowserRun): string {
  if (run.state === "waiting_approval" || run.state === "handoff") return "Needs you";
  if (run.state === "done") return `Done · ${run.stepCount} steps`;
  return runCardCopy(run).pill;
}

function tileFoot(run: BrowserRun): string {
  if (run.state === "queued") return `Queued next · ${run.computerName}`;
  if (run.state === "done") return run.result?.summary ?? "Done";
  return run.lastStep ?? "";
}

export interface LiveTileProps {
  run: BrowserRun;
  frameUrl?: string | null;
  onOpen: (run: BrowserRun) => void;
}

/**
 * Figma `Browser/Live tile` `3274:205245` (84.15): one agent's window as a 2 fps tile, its state pill, the
 * last step and the computer. Click to watch; a run that needs you is outlined.
 */
export function LiveTile({ run, frameUrl, onOpen }: LiveTileProps) {
  const copy = runCardCopy(run);
  const harness = run.actor.kind === "chat_agent" ? run.actor.harness : run.actorLabel.toLowerCase();
  const attention = run.state === "waiting_approval" || run.state === "handoff";
  const url = displayUrl(run.url);
  return (
    <button type="button" className="bu-live-tile ph-no-capture" data-testid="browser-live-tile" data-state={run.state} data-attention={attention ? "true" : undefined}
      aria-label={`${run.actorLabel} · ${run.title}: ${tilePill(run)}`} onClick={() => onOpen(run)}>
      <span className="bu-live-tile-head">
        {isAgentMarkKind(harness) ? <AgentMark agent={harness} /> : null}
        <span className="bu-title">{run.actorLabel} · {run.title}</span>
        <Pill tone={attention ? "needs-you" : copy.tone === "brand" ? "neutral" : copy.tone}>{tilePill(run)}</Pill>
      </span>
      <span className="bu-live-tile-body">
        {run.state === "queued" ? <span className="bu-live-tile-empty">Starts when a window frees</span> : (
          <>
            {url ? <span className="bu-url">{url}</span> : null}
            {frameUrl ? <img className="bu-frame" src={frameUrl} alt="" /> : (
              <span className="bu-tile-preview">
                <span className="bu-tiles" aria-hidden>
                  <span className="bu-tile" /><span className="bu-tile" /><span className="bu-tile" />
                </span>
                <span className="bu-live-unavailable">{LIVE_VIEW_UNAVAILABLE}</span>
              </span>
            )}
          </>
        )}
      </span>
      <span className="bu-live-tile-foot"><span>{tileFoot(run)}</span><span>{run.computerName}</span></span>
    </button>
  );
}
