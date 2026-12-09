import type { ReactNode } from "react";
import { inboxPill } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import { Button } from "../Button.js";
import { X } from "lucide-react";
import type { InboxRowModel } from "./inbox-model.js";
import { PILL_LABEL } from "./inbox-presentation.js";
import { Status } from "../studio/primitives/Status.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import type { StudioStatusKind } from "../studio/icon-map.js";
import type { InboxPill } from "@matrix-os/contracts/agents-orchestration";
import "./agents-page.css";

/** Figma 3c.2 titles: "ux-pass needs you", "review-3753 finished", "deploy-check failed". */
const TITLE_VERB: Record<InboxPill, string> = { needs_you: "needs you", stalled: "is stalled", failed: "failed", done: "finished", info: "" };

/**
 * One card for every surface's notification host (Figma 3c.2 `3039:5102`, 34.5): status, "<name> needs you",
 * one line, Review/Open and Dismiss. The host adapter only places it; the card is the same everywhere.
 */
export function AgentToastCard({ row, store, approval, needsYou, onOpen, onOpenInbox, onDismiss }: {
  row: InboxRowModel;
  store?: AgentsInboxStore;
  /** The bound approval card, when the item is an approval. */
  approval?: ReactNode;
  needsYou: number;
  onOpen(): void;
  onOpenInbox(): void;
  onDismiss(): void;
}) {
  const pill = inboxPill(row.item.kind);
  const cycle = row.item.source === "watchdog" && row.item.kind === "deadlock";
  function openActivity() {
    store?.activityReview?.select({ computerId: row.computerId, itemId: row.item.id });
    onOpenInbox();
  }
  function review() {
    if (!cycle) { onOpen(); return; }
    openActivity();
    onDismiss();
  }
  const status: StudioStatusKind = pill === "needs_you" || pill === "stalled" ? "needs-you" : pill === "failed" ? "failed" : pill === "done" ? "done" : "idle";
  const waiting = pill === "needs_you" || pill === "stalled";
  const subtitle = row.item.preview ?? [row.item.harness, row.computerName].filter(Boolean).join(" · ");
  return <section role="status" aria-label={`${row.item.title}: ${PILL_LABEL[pill]}`} data-testid="agent-toast" className="agents-toast ph-no-capture">
    <Status status={status} label={PILL_LABEL[pill]} />
    <div className="agents-toast-body">
      <p className="agents-toast-title">{row.item.title} {TITLE_VERB[pill]}</p>
      {!cycle && approval ? approval : subtitle ? <p className="agents-toast-line">{subtitle}</p> : null}
      <div className="agents-toast-actions">
        <Button tone="studio" size="sm" variant="secondary" onClick={review}>{waiting ? "Review" : "Open"}</Button>
        <Button tone="studio" size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
        {waiting && needsYou > 1 ? <button type="button" className="agents-toast-more" onClick={openActivity}>{needsYou} need you</button> : null}
      </div>
    </div>
    <IconButton icon={X} label="Close" className="agents-toast-close" onClick={onDismiss} />
  </section>;
}
