import type { CalendarState, CalendarStore } from "../../model";
import type { PendingDeclines } from "./pending-declines";

export function DeclineFeedback({ pending, attempts, onRetry }: {
  pending: PendingDeclines;
  attempts: CalendarState["proposalDeclines"];
  onRetry: CalendarStore["dismissProposal"];
}) {
  const count = pending.declining.length;
  const failure = attempts.find(({ status }) => status === "failed");
  return (
    <div className="oui-home__live" aria-live="polite">
      {pending.limitReached && <p className="oui-home__muted" role="status">Wait for a decline to finish, then try again.</p>}
      {count > 0 ? (
        <div className="oui-home__undo" role="status">
          <span>{count === 1 ? "Proposal declined" : `${count} proposals declined`}</span>
          <button type="button" className="oui-button oui-button--ghost" onClick={pending.undo}>Undo</button>
        </div>
      ) : failure ? (
        <div className="oui-home__undo" role="alert">
          <span>Couldn't decline {failure.proposal.title || "the proposal"}</span>
          <button type="button" className="oui-button oui-button--ghost" onClick={() => void onRetry(failure.proposal)}>Retry</button>
        </div>
      ) : attempts.some(({ status }) => status === "saving") && (
        <div className="oui-home__undo" role="status">Declining proposal…</div>
      )}
    </div>
  );
}
