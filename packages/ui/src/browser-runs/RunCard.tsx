import { Globe } from "lucide-react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { RUN_ACTION_LABELS, runCardCopy, type RunCardAction } from "./run-copy.js";

export interface RunCardProps {
  run: BrowserRun;
  computerOnline?: boolean;
  /** Disabled while a write for this run is in flight. */
  busy?: boolean;
  onAction?: (action: RunCardAction, run: BrowserRun) => void;
}

const PRIMARY: ReadonlySet<RunCardAction> = new Set(["allow", "review", "hand_back", "take_control"]);

/** Figma `Browser/Run card` `3272:205142`: title, where, last step, URL, state pill and the state's actions. */
export function RunCard({ run, computerOnline, busy, onAction }: RunCardProps) {
  const copy = runCardCopy(run, { computerOnline });
  return (
    <article className="sx-card" data-testid="browser-run-card" data-state={run.state} aria-label={run.title}>
      <div className="sx-list-row">
        <Globe aria-hidden size={14} strokeWidth={1.75} />
        <h3 className="sx-card-title">{run.title}</h3>
        <span className="sx-spacer" />
        <Pill tone={copy.tone}>{copy.pill}</Pill>
      </div>
      <span className="sx-meta">{run.actorLabel} · {run.computerName}</span>
      {run.url ? <span className="sx-meta sx-mono">{run.url.replace(/^https?:\/\//, "")}</span> : null}
      {copy.line ? <span className="sx-meta">{copy.line}</span> : null}
      {copy.actions.length > 0 && onAction ? (
        <div className="sx-row-actions">
          {copy.actions.map((action) => (
            <Button key={action} tone="studio" size="sm" variant={PRIMARY.has(action) && action === copy.actions[0] ? "primary" : "secondary"}
              disabled={busy} onClick={() => onAction(action, run)}>
              {RUN_ACTION_LABELS[action]}
            </Button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
