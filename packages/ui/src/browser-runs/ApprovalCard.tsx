import type { KeyboardEvent, Ref } from "react";
import { Globe, Keyboard } from "lucide-react";
import { browserDecisionsFor, type BrowserApproval, type BrowserDecision } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { Kbd } from "../studio/primitives/Kbd.js";
import { Pill } from "../studio/primitives/Pill.js";
import { approvalAmount, approvalDecisionLabel, HANDOFF_UNAVAILABLE_NOTE } from "./run-copy.js";

/** Sign-in and credential steps are hand-offs: only the owner can do them, so the card offers Take control. */
const HANDOFF_CLASSES: ReadonlySet<BrowserApproval["riskClass"]> = new Set(["sign_in", "credentials"]);

export interface ApprovalCardProps {
  approval: BrowserApproval;
  computerName: string;
  busy?: boolean;
  onDecide: (decision: BrowserDecision) => void;
  /**
   * Do the step yourself in the run's window. Pass it only where the host can open that window; without it a
   * hand-off says where to finish the step and offers Skip.
   */
  onTakeControl?: () => void;
  ref?: Ref<HTMLElement>;
}

/**
 * Figma `Browser/Approval` `3273:205296`: what, where, the field names with sensitive values hidden, the
 * agent's reason, then the decisions its risk class allows. Purchase and delete never offer "for this chat";
 * sign-in is a hand-off (Take control only). ⌘↵ approves while the card has focus.
 */
type Field = NonNullable<BrowserApproval["fields"]>[number];

/** Stable keys for page fields that may repeat a label ("Passenger", "Passenger"). */
function keyedFields(fields: readonly Field[]): Array<{ key: string; field: Field }> {
  const seen = new Map<string, number>();
  return fields.map((field) => {
    const count = seen.get(field.label) ?? 0;
    seen.set(field.label, count + 1);
    return { key: `${field.label}#${count}`, field };
  });
}

function approvalHeading(approval: BrowserApproval, price: string | null): string {
  if (approval.riskClass !== "purchase" || !price || approval.title.includes(price)) return approval.title;
  const item = approval.title.match(/\bwants to buy\s+(.+)$/i)?.[1]?.trim();
  return item ? `Pay ${price} · ${item}` : `Pay ${price} · ${approval.title}`;
}

export function ApprovalCard({ approval, computerName, busy, onDecide, onTakeControl, ref }: ApprovalCardProps) {
  const handoff = HANDOFF_CLASSES.has(approval.riskClass);
  const offered = browserDecisionsFor(approval.riskClass).filter((decision) => decision !== "cancel");
  const offersChatGrant = offered.includes("allow_in_chat");
  // The server-set amount always shows, even when the page fields omit it (or label it Total). Show
  // Merchant only when supplied by the payload; otherwise label the page origin "Site" (never guess Merchant).
  const price = approvalAmount(approval);
  const pageFields = approval.fields ?? [];
  const hasAmount = pageFields.some((field) => field.label === "Amount");
  const normalizedPageFields = price && !hasAmount
    ? pageFields.filter((field) => field.label !== "Total")
    : pageFields;
  const withAmount = price && !hasAmount
    ? [{ label: "Amount", value: `${price} ${approval.currency}`, mono: true }, ...normalizedPageFields]
    : normalizedPageFields;
  const hasOriginField = withAmount.some((field) => field.label === "Merchant" || field.label === "Site");
  const fields = approval.riskClass === "purchase" && !hasOriginField
    ? [...withAmount, { label: "Site", value: approval.origin, mono: true }]
    : withAmount;
  const heading = approvalHeading(approval, price);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // A held ⌘↵ repeats; only the first press answers.
    if (handoff || busy || event.repeat || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    onDecide("allow_once");
  };

  return (
    <section ref={ref} className="bu-approval ph-no-capture" data-testid="browser-approval" data-kind={approval.riskClass} aria-label="Needs your approval"
      tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="bu-approval-head">
        <span className="bu-dot" aria-hidden />
        <h3 className="bu-approval-title">{heading}</h3>
        <Pill tone="needs-you">{handoff ? "Only you" : "Needs you"}</Pill>
      </div>
      <div className="bu-details">
        <span className="bu-thumb-lg" aria-hidden />
        <dl className="bu-fields">
          <div className="bu-fields-where">
            <Globe aria-hidden strokeWidth={1.75} />
            <span className="bu-fields-where-text">{approval.page ? `${approval.page} · ${approval.origin}` : approval.origin}</span>
          </div>
          {keyedFields(fields).map(({ key, field }) => (
            <div key={key} className="bu-field">
              <dt>{field.label}</dt>
              <dd data-mono={field.mono && field.value !== null ? "true" : undefined} data-hidden={field.value === null ? "true" : undefined}>{field.value ?? "hidden"}</dd>
            </div>
          ))}
        </dl>
      </div>
      {approval.why ? <p className="bu-reason">Reason: {approval.why}</p> : null}
      <div className="bu-actions">
        {handoff ? (
          <>
            {onTakeControl ? (
              <Button tone="studio" size="sm" variant="primary" disabled={busy} onClick={onTakeControl}>
                <Keyboard aria-hidden strokeWidth={1.75} />Take control
              </Button>
            ) : <span className="bu-caption" role="note">{HANDOFF_UNAVAILABLE_NOTE}</span>}
            <Button tone="studio" size="sm" variant={onTakeControl ? "ghost" : "outline"} disabled={busy} onClick={() => onDecide("not_now")}>Skip this site</Button>
          </>
        ) : (
          <>
            {offered.map((decision) => (
              <Button key={decision} tone="studio" size="sm" variant={decision === "allow_once" ? "primary" : decision === "allow_in_chat" ? "secondary" : "ghost"}
                disabled={busy} onClick={() => onDecide(decision)}>
                {approvalDecisionLabel(decision, offersChatGrant)}
              </Button>
            ))}
            {onTakeControl ? (
              <Button tone="studio" size="sm" variant="ghost" disabled={busy} onClick={onTakeControl}>
                <Keyboard aria-hidden strokeWidth={1.75} />Take control
              </Button>
            ) : null}
          </>
        )}
        <span className="bu-actions-spacer" />
        <span className="bu-caption">{computerName} · Agents profile</span>
        {handoff ? null : <Kbd shortcut="Mod+Enter" />}
      </div>
    </section>
  );
}
