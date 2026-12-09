import type { RabbitApprovalReview } from "@matrix-os/contracts/rabbits";

/**
 * Everything an approval authorizes, shown before its one-click Approve (Codex r6 P0): the whole preview, the account it
 * acts as and who sees the result. Hosts offer Approve only next to this; without a review the owner reviews it in chat.
 */
export function ApprovalReview({ review }: { review: RabbitApprovalReview }) {
  return (
    <div className="matrix-rabbit-approval-review">
      <p className="matrix-rabbit-approval-preview">{review.preview}</p>
      <dl>
        {review.account ? <div><dt>Acts as</dt><dd>{review.account.label}</dd></div> : null}
        <div><dt>Seen by</dt><dd>{review.audience === "direct" ? "You and this rabbit" : "Everyone in its group chat"}</dd></div>
      </dl>
    </div>
  );
}
