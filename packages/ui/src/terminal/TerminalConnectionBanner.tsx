// The reconnecting and offline banners (spec 2772 E7; Figma 3f.3 3046:9545, 3f.4 3046:9966).
// The banner overlays the terminal: no spinner over the output and no layout shift.
import type { ReactElement } from "react";
import type { TerminalConnectionView } from "./connection-state";

function hhmm(at: number | null): string {
  if (at === null) return "—";
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function TerminalConnectionBanner(props: { view: TerminalConnectionView; computer: string; onRetry(): void }): ReactElement | null {
  const { view, computer } = props;
  if (view.phase === "live" || view.phase === "grace") return null;
  if (view.phase === "reconnecting") {
    return (
      <div role="status" aria-live="polite" className="matrix-terminal-connection-banner" data-phase="reconnecting">
        Reconnecting to {computer}. Your tabs and agents keep running there. · Last update {hhmm(view.lastOutputAt)}
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" className="matrix-terminal-connection-banner" data-phase="offline">
      <span>{computer} is offline · Output up to {hhmm(view.lastOutputAt)} is kept. Agents resume when it's back; nothing is lost.</span>
      <button type="button" onClick={props.onRetry}>Retry</button>
    </div>
  );
}
