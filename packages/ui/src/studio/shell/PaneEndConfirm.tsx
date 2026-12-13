import { useState, type KeyboardEvent } from "react";
import { Button } from "../../Button.js";

/**
 * The in-pane "End X?" card (herdr ⌘W, Hamed: in-app, non-blocking, keyboard-friendly), shared by Web and Electron
 * Studio. Focus starts on End, so Enter ends and Escape keeps. `onEnd` resolves true once the computer ended it.
 */
export function PaneEndConfirm({ title, program, description, onKeep, onEnd }: {
  title: string;
  program: string | null;
  /** Replaces "<program> is still running." when nothing is known to be running (a chat's terminal tab). */
  description?: string;
  onKeep: () => void;
  onEnd: () => Promise<boolean>;
}) {
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);
  const keep = () => { setFailed(false); onKeep(); };
  const end = async () => {
    setEnding(true);
    const ok = await onEnd();
    setEnding(false);
    if (!ok) setFailed(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); keep(); }
  };
  return (
    <div className="st-pane-confirm ph-no-capture" role="alertdialog" aria-label={`End ${title}?`} onKeyDown={onKeyDown}>
      <div className="st-pane-confirm-text">
        <span className="st-pane-confirm-title">{`End ${title}?`}</span>
        <span className="st-pane-confirm-desc">{failed ? "It could not be ended. Try again." : description ?? `${program ?? "A program"} is still running.`}</span>
      </div>
      <Button tone="studio" variant="ghost" size="sm" onClick={keep}>Keep</Button>
      <Button tone="studio" variant="destructive" size="sm" disabled={ending} autoFocus onClick={() => void end()}>End</Button>
    </div>
  );
}
