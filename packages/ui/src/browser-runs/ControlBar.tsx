import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { RunActionButtons } from "./RunActions.js";
import { controlBarCopy, type RunCardAction } from "./run-copy.js";

export interface ControlBarProps {
  run: BrowserRun;
  /** The Browser tab form (84.4): "codex is browsing in this window on Main computer · Agents profile". */
  wide?: boolean;
  busy?: boolean;
  /** Replaces the state text ("2FA needed · acme-ledger paused" in Needs you). */
  text?: string;
  onAction?: (action: RunCardAction, run: BrowserRun) => void;
}

/**
 * Figma `Browser/Control bar` `3274:205179`: the tinted strip above a watched window. Watching never takes
 * control; "Observe" is the pressed default and Take control is explicit (M16.1 rule, same on desktop).
 */
export function ControlBar({ run, wide, busy, text, onAction }: ControlBarProps) {
  const copy = controlBarCopy(run, wide);
  return (
    <div className="bu-bar" data-mode={copy.mode} data-testid="browser-control-bar" role="toolbar" aria-label="Browser control">
      <span className="bu-bar-text">{text ?? copy.text}</span>
      <RunActionButtons run={run} actions={copy.actions} busy={busy} onAction={onAction}
        primary={copy.primary} pressed={copy.mode === "agent" ? "watch" : undefined} labels={{ watch: "Observe" }} />
    </div>
  );
}
