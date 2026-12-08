import { brainErrorCopy } from "@matrix-os/contracts/brain";

export interface ConflictBannerProps {
  deletedElsewhere: boolean;
  onKeepMine(): void;
  onUseTheirs(): void;
}

/** A lost save race. The local text stays visible until the person picks a side. */
export function ConflictBanner({ deletedElsewhere, onKeepMine, onUseTheirs }: ConflictBannerProps) {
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
    </div>
  );
}
