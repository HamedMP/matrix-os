import { memoryUsageLabel, type SystemCapacity } from "@matrix-os/contracts/lifecycle";

export interface ComputerFullDialogProps {
  computerLabel: string;
  planLabel: string;
  capacity: SystemCapacity;
  /** The next plan up, when there is one (Upgrade, prorated today). */
  nextPlan?: { label: string; memoryGb: number; agentsEstimate: string; monthlyUsd: number } | null;
  /** Sessions ahead in WS-4's queue; null when unknown. */
  queueAhead: number | null;
  onUpgrade?: () => void;
  /** Present only where a local machine can run it (Electron on a Mac). */
  onRunHere?: () => void;
  onKeepQueued(): void;
  onStopIdle?: () => void;
  onClose(): void;
}

/**
 * L13.4 (Figma 3187:147766): the computer is at its memory limit. The
 * launch is never failed: the session waits in the queue unless the owner
 * picks another way. Unknown counts are left out, not shown as zero.
 */
export function ComputerFullDialog(props: ComputerFullDialogProps) {
  const { capacity } = props;
  const sessions = capacity.sessions !== null ? `${capacity.sessions} sessions use ${memoryUsageLabel(capacity)}` : `${memoryUsageLabel(capacity)} in use`;
  const idle = capacity.idleSessions?.[0] ?? null;
  return (
    <div className="mx-dialog-backdrop">
      <div className="mx-dialog mx-full" role="dialog" aria-modal="true" aria-labelledby="mx-full-title">
        <h2 id="mx-full-title" className="mx-dialog__title">{props.computerLabel} is full</h2>
        <p className="mx-dialog__lede">{props.planLabel} · {sessions}. New sessions wait in a queue instead of slowing the others down.</p>
        <div className="mx-full__rows">
          {props.nextPlan && props.onUpgrade ? (
            <div className="mx-settings-row">
              <div className="mx-settings-row__text">
                <span className="mx-settings-row__label">Upgrade to {props.nextPlan.label}</span>
                <span className="mx-settings-row__description">{props.nextPlan.memoryGb} GB · {props.nextPlan.agentsEstimate} · ${props.nextPlan.monthlyUsd} / month, prorated today</span>
              </div>
              <button type="button" className="mx-button mx-button--primary" onClick={props.onUpgrade}>Upgrade</button>
            </div>
          ) : null}
          {props.onRunHere ? (
            <div className="mx-settings-row">
              <div className="mx-settings-row__text">
                <span className="mx-settings-row__label">Run it on this computer</span>
                <span className="mx-settings-row__description">Free · uses your laptop while it is awake</span>
              </div>
              <button type="button" className="mx-button" onClick={props.onRunHere}>Run here</button>
            </div>
          ) : null}
          <div className="mx-settings-row">
            <div className="mx-settings-row__text">
              <span className="mx-settings-row__label">Keep it queued</span>
              <span className="mx-settings-row__description">Starts when a session ends{props.queueAhead !== null ? ` · ${props.queueAhead} ahead` : ""}</span>
            </div>
            <button type="button" className="mx-button" onClick={props.onKeepQueued}>Keep queued</button>
          </div>
          {idle && props.onStopIdle ? (
            <div className="mx-settings-row">
              <div className="mx-settings-row__text">
                <span className="mx-settings-row__label">Stop an idle session</span>
                <span className="mx-settings-row__description">{idle.label} has been idle for 1 h or more</span>
              </div>
              <button type="button" className="mx-button" onClick={props.onStopIdle}>Choose…</button>
            </div>
          ) : null}
        </div>
        <div className="mx-dialog__actions">
          <button type="button" className="mx-button mx-button--quiet" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
