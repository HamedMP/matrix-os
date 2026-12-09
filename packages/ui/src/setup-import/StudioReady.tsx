import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import "../compute-onboarding/compute-onboarding.css";

export interface ImportSummary {
  tools: number;
  livePanes: number;
  skills: number;
  sessions: number;
}

/** "Imported 5 tools · 6 live panes · 28 skills · 1,970 sessions." */
export function importSummaryText(summary: ImportSummary): string {
  return `Imported ${summary.tools} tools · ${summary.livePanes} live panes · ${summary.skills} skills · ${summary.sessions.toLocaleString("en-US")} sessions.`;
}

/**
 * Figma 87.9: the dismissible banner on top of Studio after an import, linking back to the report and Undo.
 * WS-3 mounts it through its shell banner slot.
 */
export function ImportDoneBanner({ summary, onReport, onUndo, onDismiss }: { summary: ImportSummary; onReport: () => void; onUndo: () => void; onDismiss?: () => void }) {
  return (
    <div className="cx-card" data-tone="done" role="status" data-testid="import-done-banner">
      <div className="cx-card-head">
        <span className="cx-card-title">{importSummaryText(summary)}</span>
        <span className="cx-spacer" />
        <Button tone="studio" variant="secondary" size="sm" onClick={onReport}>Report</Button>
        <Button tone="studio" variant="secondary" size="sm" onClick={onUndo}>Undo</Button>
        {onDismiss ? <Button tone="studio" variant="ghost" size="sm" aria-label="Dismiss" onClick={onDismiss}>×</Button> : null}
      </div>
    </div>
  );
}

export type AdoptedMultiplexer = "tmux" | "zellij" | "herdr";
const MULTIPLEXER_LABEL: Record<AdoptedMultiplexer, string> = { tmux: "tmux", zellij: "zellij", herdr: "Herdr" };

/**
 * Figma 87.9: header for a pane attached in place. Detach leaves the process running; Move engine hands it
 * to herdr-core through WS-1's idle-fenced protocol. WS-1 mounts it above adopted terminal panes.
 */
export function AdoptedPaneHeader({ multiplexer, computerName, cwd, busy = false, onMove, onDetach }: {
  multiplexer: AdoptedMultiplexer;
  computerName: string;
  cwd: string;
  busy?: boolean;
  onMove: () => void;
  onDetach: () => void;
}) {
  return (
    <div className="cx-pane-header" data-testid="adopted-pane-header">
      <Pill tone="info">Attached · {MULTIPLEXER_LABEL[multiplexer]}</Pill>
      <span className="cx-meta">{computerName} · {cwd}</span>
      <span className="cx-spacer" />
      <Button tone="studio" size="sm" disabled={busy} onClick={onMove}>Move engine</Button>
      <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={onDetach}>Detach</Button>
      <InfoTip label={`Attached to your ${MULTIPLEXER_LABEL[multiplexer]} session — nothing restarted. Move engine hands it to herdr-core; Detach leaves it running.`} />
    </div>
  );
}
