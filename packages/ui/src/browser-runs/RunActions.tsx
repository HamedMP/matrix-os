import { ExternalLink, Eye, Keyboard, List, Play, RotateCw, Square, type LucideIcon } from "lucide-react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { RUN_ACTION_LABELS, runActionWeight, type RunCardAction } from "./run-copy.js";

const ACTION_ICONS: Partial<Record<RunCardAction, LucideIcon>> = {
  watch: Eye, take_control: Keyboard, open_window: ExternalLink, stop: Square, hand_back: Play, retry: RotateCw, open: ExternalLink, steps: List,
};

export interface RunActionButtonsProps {
  run: BrowserRun;
  actions: readonly RunCardAction[];
  busy?: boolean;
  disabledAction?: RunCardAction;
  /** The pressed segment in a control bar ("Observe" while watching). */
  pressed?: RunCardAction;
  labels?: Partial<Record<RunCardAction, string>>;
  /** Overrides the card weighting: this action is the dark button, the rest are quiet. */
  primary?: RunCardAction | null;
  onAction?: (action: RunCardAction, run: BrowserRun) => void;
}

/** The state's buttons, weighted as in Figma 84.0: one primary or outlined lead, the rest quiet. */
export function RunActionButtons({ run, actions, busy, disabledAction, pressed, labels, primary, onAction }: RunActionButtonsProps) {
  if (!onAction || actions.length === 0) return null;
  return (
    <>
      {actions.map((action, index) => {
        const Icon = ACTION_ICONS[action];
        const weight = primary === undefined ? runActionWeight(run.state, action, index) : action === primary ? "primary" : "ghost";
        const isPressed = pressed === action;
        const label = labels?.[action] ?? RUN_ACTION_LABELS[action];
        return (
          <Button key={action} tone="studio" size="sm" variant={isPressed ? "outline" : weight} disabled={busy || action === disabledAction}
            data-action={action} data-has-icon={Icon ? "true" : undefined}
            data-pressed={isPressed ? "true" : undefined} aria-pressed={pressed ? isPressed : undefined}
            title={label}
            onClick={() => onAction(action, run)}>
            {Icon ? <Icon aria-hidden strokeWidth={1.75} /> : null}
            <span className="bu-btn-label">{label}</span>
          </Button>
        );
      })}
    </>
  );
}
