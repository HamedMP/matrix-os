"use client";

import { useState, type ComponentProps } from "react";
import { TerminalPane } from "./TerminalPane";
import { isHerdrRefKey } from "./herdr-shell-session";

export interface TerminalPaneSurfaceProps extends ComponentProps<typeof TerminalPane> {
  unavailable?: boolean;
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
}

/** The terminal and its recovery state are shared by the standalone and Studio layouts. */
export function TerminalPaneSurface({ unavailable, onRecoverSession, ...pane }: TerminalPaneSurfaceProps) {
  if (unavailable && pane.sessionId) {
    if (isHerdrRefKey(pane.sessionId)) return <EndedHerdrSessionPane />;
    return <RecoverableSessionPane sessionId={pane.sessionId} cwd={pane.cwd} onRecoverSession={onRecoverSession} />;
  }
  return <TerminalPane {...pane} />;
}

/** An ended Herdr terminal: herdr-core owns it, so Matrix offers no recovery. */
function EndedHerdrSessionPane() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="text-sm font-semibold">This Herdr session has ended</div>
        <p className="m-0 text-xs text-muted-foreground">
          Close this pane, or open another session from Herdr sessions in the sidebar.
        </p>
      </div>
    </div>
  );
}

function RecoverableSessionPane({
  sessionId,
  cwd,
  onRecoverSession,
}: {
  sessionId: string;
  cwd: string;
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
}) {
  const [recovering, setRecovering] = useState(false);
  const [failed, setFailed] = useState(false);

  const recover = async () => {
    if (recovering || !onRecoverSession) return;
    setRecovering(true);
    setFailed(false);
    const recovered = await onRecoverSession(sessionId, cwd);
    if (!recovered) {
      setFailed(true);
      setRecovering(false);
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="text-sm font-semibold">Session is unavailable</div>
        <p className="m-0 text-xs text-muted-foreground">
          {sessionId} stopped unexpectedly. Matrix will not recreate it without your permission.
        </p>
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-60"
          disabled={recovering || !onRecoverSession}
          onClick={() => void recover()}
          aria-label={`Recover ${sessionId}`}
        >
          {recovering ? "Recovering..." : "Recover session"}
        </button>
        {failed ? <div role="alert" className="text-xs text-destructive">Recovery failed. Try again.</div> : null}
      </div>
    </div>
  );
}
