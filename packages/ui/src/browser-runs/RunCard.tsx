import { Globe } from "lucide-react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { Pill } from "../studio/primitives/Pill.js";
import { LivePreview } from "./LivePreview.js";
import { RunActionButtons } from "./RunActions.js";
import { runCardCopy, runWhere, type RunCardAction } from "./run-copy.js";

export interface RunCardProps {
  run: BrowserRun;
  computerOnline?: boolean;
  /** Disabled while a write for this run is in flight. */
  busy?: boolean;
  retry?: { disabled: boolean; pending: boolean; feedback?: string; failed?: boolean };
  frameUrl?: string | null;
  onAction?: (action: RunCardAction, run: BrowserRun) => void;
  /** Actions this host cannot perform (no Browser tab, no retry path): hidden rather than inert. */
  omit?: readonly RunCardAction[];
  /** False where the host can't open the run's window: Take control is hidden and hand-offs offer Skip. */
  canTakeControl?: boolean;
}

function runSiteHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "");
    return host || null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function cardTitle(run: BrowserRun): string {
  if (run.state === "first_use") return "Allow browser access?";
  const host = runSiteHost(run.url);
  if (!host) return run.title;
  if (run.state === "done" || run.state === "failed" || run.state === "stopped" || run.state === "expired") {
    return `Browsed ${host}`;
  }
  if (run.state === "queued") return `Waiting to browse ${host}`;
  return `Browsing ${host}`;
}

function cardWhere(run: BrowserRun): string {
  if (run.state === "first_use") return `${run.actorLabel} · ${run.computerName} · first use`;
  return runWhere(run);
}

/**
 * Figma `Browser/Run card` `3272:205142`: one agent browser run, inline in a chat thread, rabbit Activity,
 * the overlay or a swarm list. Head (title, where, state pill), live view, then the foot line and actions.
 */
export function RunCard({ run, computerOnline, busy, retry, frameUrl, onAction, omit, canTakeControl = true }: RunCardProps) {
  const copy = runCardCopy(run, { computerOnline, canTakeControl });
  const hidden = omit && omit.length > 0 ? new Set(omit) : null;
  return (
    <article className="bu-card ph-no-capture" data-testid="browser-run-card" data-state={run.state} data-attention={copy.attention ? "true" : undefined} aria-label={cardTitle(run)}>
      <div className="bu-head">
        <Globe aria-hidden strokeWidth={1.75} />
        <div className="bu-head-text">
          <h3 className="bu-title">{cardTitle(run)}</h3>
          <span className="bu-where">{cardWhere(run)}</span>
        </div>
        <Pill tone={copy.tone}>{copy.pill}</Pill>
      </div>
      {copy.live ? <LivePreview run={run} frameUrl={frameUrl} /> : null}
      <div className="bu-foot">
        <span className="bu-line">{copy.line}</span>
        <RunActionButtons run={run} actions={hidden ? copy.actions.filter((action) => !hidden.has(action)) : copy.actions} busy={busy}
          disabledAction={retry?.disabled ? "retry" : undefined} labels={retry?.pending ? { retry: "Retrying…" } : undefined} onAction={onAction} />
      </div>
      {retry?.feedback ? <p className="bu-caption" role={retry.failed ? "alert" : "status"}>{retry.feedback}</p> : null}
    </article>
  );
}
