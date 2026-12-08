import { useState } from "react";
import { brainErrorCopy } from "@matrix-os/contracts/brain";
import { ConflictDiff } from "./ConflictDiff.js";

export interface ConflictBannerProps {
  deletedElsewhere: boolean;
  /** The local text and the server copy; the diff is offered when both exist. */
  mine?: string;
  theirs?: string | null;
  onKeepMine(): void;
  onUseTheirs(): void;
}

/** A lost save race. The local text stays visible until the person picks a side. */
export function ConflictBanner({ deletedElsewhere, mine, theirs, onKeepMine, onUseTheirs }: ConflictBannerProps) {
  const [showDiff, setShowDiff] = useState(false);
  const canDiff = !deletedElsewhere && typeof mine === "string" && typeof theirs === "string";
  return (
    <div className="mxb-conflict" role="alert">
      <span className="mxb-conflict__text">
        {deletedElsewhere ? "This note was deleted somewhere else. Your text is still here." : `${brainErrorCopy("conflict")} Your text is still here.`}
      </span>
      <button type="button" className="mxb-button mxb-button--primary" onClick={onKeepMine}>
        Keep mine
      </button>
      <button type="button" className="mxb-button" onClick={onUseTheirs}>
        {deletedElsewhere ? "Discard mine" : "Use theirs"}
      </button>
      {canDiff && (
        <button type="button" className="mxb-button" aria-expanded={showDiff} onClick={() => setShowDiff(!showDiff)}>
          {showDiff ? "Hide diff" : "Show diff"}
        </button>
      )}
      {canDiff && showDiff && <ConflictDiff mine={mine} theirs={theirs} />}
    </div>
  );
}
