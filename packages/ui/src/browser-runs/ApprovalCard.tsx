import { ShieldAlert } from "lucide-react";
import { browserDecisionsFor, type BrowserApproval, type BrowserDecision } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";

const DECISION_LABELS: Record<BrowserDecision, string> = {
  allow_once: "Approve", allow_in_chat: "Approve for this chat", not_now: "Not now", cancel: "Cancel",
};

function amount(approval: BrowserApproval): string | null {
  if (approval.amountMinor === undefined || !approval.currency) return null;
  return new Intl.NumberFormat(undefined, { style: "currency", currency: approval.currency }).format(approval.amountMinor / 100);
}

export interface ApprovalCardProps {
  approval: BrowserApproval;
  computerName: string;
  busy?: boolean;
  onDecide: (decision: BrowserDecision) => void;
}

/** Figma `Browser/Approval` `3273:205296`: what, where, the agent's reason, then the decisions its risk class allows. */
export function ApprovalCard({ approval, computerName, busy, onDecide }: ApprovalCardProps) {
  const price = amount(approval);
  return (
    <section className="sx-card" data-tone="warn" aria-label="Needs your approval" data-testid="browser-approval">
      <div className="sx-list-row">
        <ShieldAlert aria-hidden size={14} strokeWidth={1.75} />
        <h3 className="sx-card-title">{approval.title}{price ? ` · ${price}` : ""}</h3>
        <span className="sx-spacer" />
        <Pill tone="needs-you">{approval.riskClass.replace("_", " ")}</Pill>
      </div>
      <span className="sx-meta">{approval.origin} · {computerName} · Agents profile</span>
      {approval.why ? <span className="sx-meta">the agent says: {approval.why}</span> : null}
      <div className="sx-row-actions">
        {browserDecisionsFor(approval.riskClass).map((decision) => (
          <Button key={decision} tone="studio" size="sm" variant={decision === "allow_once" ? "primary" : "secondary"} disabled={busy} onClick={() => onDecide(decision)}>
            {DECISION_LABELS[decision]}
          </Button>
        ))}
      </div>
    </section>
  );
}
