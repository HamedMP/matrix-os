import type { BrowserAgentAccess, BrowserRun } from "@matrix-os/contracts/browser-runs";
import { RunActionButtons } from "./RunActions.js";
import { controlBarCopy, type RunCardAction } from "./run-copy.js";

export interface ControlBarProps {
  run: BrowserRun;
  /** The Browser tab form (84.4): "codex is browsing in this window on Main computer · Agents profile". */
  wide?: boolean;
  busy?: boolean;
  /** Replaces the state text ("2FA needed · acme-ledger paused" in Needs you). */
  text?: string;
  /** False where the host has no window for the owner to act in: Take control is hidden, hand-offs offer Skip. */
  canTakeControl?: boolean;
  /** Actions this host can't perform: hidden rather than inert. */
  omit?: readonly RunCardAction[];
  /** Stored agent access state for this computer; suppresses stale first-use prompts once access is already set. */
  accessState?: BrowserAgentAccess["state"] | null;
  onAction?: (action: RunCardAction, run: BrowserRun) => void;
}

/**
 * Figma `Browser/Control bar` `3274:205179`: the tinted strip above a watched window. Watching never takes
 * control; "Observe" is the pressed default and Take control is explicit (M16.1 rule, same on desktop).
 */
export function ControlBar({ run, wide, busy, text, canTakeControl = true, omit, accessState, onAction }: ControlBarProps) {
  const copy = controlBarCopy(run, wide, canTakeControl, accessState);
  const hidden = omit && omit.length > 0 ? new Set(omit) : null;
  const actions = hidden ? copy.actions.filter((action) => !hidden.has(action)) : copy.actions;
  const label = canTakeControl ? text ?? copy.text : copy.text;
  return (
    <div className="bu-bar ph-no-capture" data-mode={copy.mode} data-testid="browser-control-bar" role="toolbar" aria-label="Browser control">
      <span className="bu-bar-text" title={label}>{label}</span>
      <RunActionButtons run={run} actions={actions} busy={busy} onAction={onAction}
        primary={copy.primary} pressed={copy.mode === "agent" ? "watch" : undefined} labels={{ watch: "Observe" }} />
    </div>
  );
}
