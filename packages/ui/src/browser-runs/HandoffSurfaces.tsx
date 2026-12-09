import { useRef } from "react";
import type { BrowserDecision, BrowserRiskClass, BrowserRun } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { ControlBar } from "./ControlBar.js";
import { LivePage } from "./LivePreview.js";
import { RunCard } from "./RunCard.js";
import { handoffNoun, type RunCardAction } from "./run-copy.js";

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export interface BrowserHandoffCardProps {
  run: BrowserRun;
  /** "Employee" for a team rabbit, omitted otherwise. */
  actorKind?: string;
  busy?: boolean;
  /** Takes control and opens the run's window. Absent where the host can't open it: the card says where to go. */
  onTakeControl?: (run: BrowserRun) => void;
  /** Skip this site (`not_now`). */
  onSkip?: (run: BrowserRun) => void;
  onStop: (run: BrowserRun) => void;
}

/**
 * Needs you · a hand-off (Figma 84.13, BJ-12): an unattended rabbit run paused at 2FA, CAPTCHA or a
 * sign-in. Says how long the page is held and that nothing was submitted; Take control opens the live view.
 * WS-6 (Needs you) and WS-4 (inbox) mount it.
 */
export function BrowserHandoffCard({ run, actorKind, busy, onTakeControl, onSkip, onStop }: BrowserHandoffCardProps) {
  const noun = handoffNoun(run.approval);
  const origin = run.approval?.origin ?? run.computerName;
  const holds = run.approval ? clock(run.approval.expiresAt) : null;
  const onAction = (action: RunCardAction, target: BrowserRun) => {
    if (action === "take_control") onTakeControl?.(target);
    else if (action === "skip") onSkip?.(target);
    else if (action === "stop") onStop(target);
  };
  return (
    <article className="bu-needs ph-no-capture" data-testid="browser-handoff-card" aria-label={`${run.actorLabel} needs ${noun}`}>
      <div className="bu-head">
        <div className="bu-head-text">
          <h3 className="bu-title">{run.actorLabel} needs {noun} · {origin}</h3>
          <span className="bu-line">{run.title} paused at {noun}.{holds ? ` Stops ${holds}` : ""} · nothing submitted.</span>
        </div>
        {actorKind ? <Pill>{actorKind}</Pill> : null}
        {holds ? <Pill tone="needs-you">Holds until {holds}</Pill> : null}
        <InfoTip label="Only you can enter codes and passwords. The agent can't read this page." />
      </div>
      <ControlBar run={run} busy={busy} text={`${noun} needed · ${run.computerName} paused`} canTakeControl={Boolean(onTakeControl)}
        omit={onSkip ? undefined : ["skip"]} onAction={onAction} />
      <LivePage run={run} />
      {/* Without a take-over route the bar already says so and carries Skip and Stop: no second copy. */}
      {onTakeControl ? (
        <div className="bu-actions">
          <Button tone="studio" size="sm" variant="primary" disabled={busy} onClick={() => onTakeControl(run)}>Take control</Button>
          <Button tone="studio" size="sm" variant="ghost" disabled={busy} onClick={() => onStop(run)}>Stop the run</Button>
          <span className="bu-caption">Take control · one-time hand-off</span>
        </div>
      ) : null}
    </article>
  );
}

/** Purchases are always a tap; hand-offs are the owner's to do, so voice never approves them. */
const NO_VOICE_APPROVAL: ReadonlySet<BrowserRiskClass> = new Set(["purchase", "sign_in", "credentials", "upload", "permission"]);

export interface OverlayBrowserRunProps {
  run: BrowserRun;
  omit?: readonly RunCardAction[];
  voiceApprovalAvailable?: boolean;
  busy?: boolean;
  /** False where the host can't open the run's window (see `RunCard`). */
  canTakeControl?: boolean;
  onAction: (action: RunCardAction, run: BrowserRun) => void;
  onDecide: (run: BrowserRun, decision: BrowserDecision) => void;
}

/**
 * The rabbit overlay's browser task (Figma 84.14, BJ-13): the run card in the overlay's width with the same
 * approval card under it, and the voice hint. WS-14 mounts it in the overlay.
 */
export function OverlayBrowserRun({ run, busy, onAction, onDecide, omit = [], voiceApprovalAvailable = true, canTakeControl = true }: OverlayBrowserRunProps) {
  const approvalRef = useRef<HTMLElement>(null);
  const waiting = run.state === "waiting_approval" && run.approval;
  return (
    <div className="bu-thread bu-overlay-run ph-no-capture" data-testid="overlay-browser-run">
      <RunCard run={run} busy={busy} canTakeControl={canTakeControl} onAction={(action, target) => {
        if (action === "review") approvalRef.current?.focus();
        else onAction(action, target);
      }} omit={["watch", "steps", ...omit]} />
      {waiting && run.approval ? (
        <>
          <ApprovalCard key={run.approval.approvalId} ref={approvalRef} approval={run.approval} computerName={run.computerName} busy={busy}
            onDecide={(decision) => onDecide(run, decision)} onTakeControl={canTakeControl ? () => onAction("take_control", run) : undefined} />
          {voiceApprovalAvailable && !NO_VOICE_APPROVAL.has(run.approval.riskClass) ? <span className="bu-caption">Say “yes” to approve.</span> : null}
        </>
      ) : null}
    </div>
  );
}
