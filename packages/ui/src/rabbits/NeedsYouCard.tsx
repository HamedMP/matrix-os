import { useContext } from "react";
import { KeyRound } from "lucide-react";
import type { RabbitNeedsYouItem } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { ApprovalReview } from "./ApprovalReview.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";
import { useNeedsYou, type NeedsYouClient, type NeedsYouState } from "./use-needs-you.js";

const FIX_LABEL: Record<RabbitNeedsYouItem["fix"]["kind"], string> = {
  approve: "Approve", answer: "Answer", grant: "Review access", raise_budget: "Raise budget", connect: "Connect",
  start_computer: "Wake its computer", retry_task: "Retry",
};

/** What the item asks: the full action under review (Codex r6 P0: never a one-click answer without it), else its cause. */
export function NeedsYouReason({ item }: { item: RabbitNeedsYouItem }) {
  return item.fix.kind === "approve" && item.fix.review ? <ApprovalReview review={item.fix.review} /> : <p>{item.cause}</p>;
}

/** One item's answers: the grant strip and its quiet actions, or the one fix that needs its chat. */
export function NeedsYouFix({ item, needs, profileRevision, onOpenChat, aside }: {
  item: RabbitNeedsYouItem;
  needs: NeedsYouState;
  profileRevision?: number;
  onOpenChat?: (chatId: string) => void;
  /** Right-aligned caption on the quiet-actions row (R.10 focus card). */
  aside?: string;
}) {
  const studio = useContext(RabbitStudioPresentation);
  const tone = studio ? "studio" as const : undefined;
  const { busy } = needs;
  const working = busy?.itemId === item.itemId;
  const review = item.fix.kind === "approve" ? item.fix.review : undefined;
  if (!review) {
    // Too large to show here, or a fix that needs a conversation: the owner finishes it in the rabbit's chat.
    if (item.fix.kind === "approve") {
      return onOpenChat ? <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>Review in its chat</button>
        : <span className="matrix-rabbit-caption">Review it in its chat.</span>;
    }
    return onOpenChat ? <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>{FIX_LABEL[item.fix.kind]}</button>
      : <span className="matrix-rabbit-caption">Fix it in its chat.</span>;
  }
  const grant = item.fix.grant;
  const standing = grant?.persistent && profileRevision !== undefined ? profileRevision : undefined;
  return (
    <div className="matrix-rabbit-grant">
      <div className="matrix-rabbit-grant-strip">
        <KeyRound aria-hidden="true" size={15} />
        <span>{grant?.label ?? "Allow this one step"}</span>
        {standing !== undefined ? (
          <Button size="sm" tone={tone} disabled={working} onClick={() => void needs.grantAndContinue(item, standing)}>
            {working && busy?.action === "continue" ? "Granting…" : "Grant and continue"}
          </Button>
        ) : (
          <Button size="sm" tone={tone} disabled={working} onClick={() => void needs.grantOnce(item)}>
            {working && busy?.action === "once" ? "Approving…" : "Grant once"}
          </Button>
        )}
      </div>
      <div className="matrix-rabbit-grant-actions">
        {standing !== undefined ? (
          <Button size="sm" variant="ghost" tone={tone} disabled={working} onClick={() => void needs.grantOnce(item)}>
            {working && busy?.action === "once" ? "Approving…" : "Grant once"}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" tone={tone} disabled={working} onClick={() => void needs.askLater(item)}>Ask me later</Button>
        {aside ? <span className="matrix-rabbit-grant-aside">{aside}</span> : null}
      </div>
    </div>
  );
}

/** The profile's Needs you list (shown once the focused card is set aside). */
export function NeedsYouList({ needs, profileRevision, onOpenChat }: {
  needs: NeedsYouState;
  profileRevision?: number;
  onOpenChat?: (chatId: string) => void;
}) {
  if (!needs.items || needs.items.length === 0) return null;
  return (
    <section className="matrix-rabbit-needs-you" aria-labelledby="rabbit-needs-you">
      <h2 id="rabbit-needs-you">Needs you</h2>
      {needs.error ? <p className="matrix-rabbit-empty-line" role="alert">{needs.error}</p> : null}
      <ul>
        {needs.items.map((item) => (
          <li key={item.itemId}>
            <div>
              <strong>{item.title}</strong>
              <NeedsYouReason item={item} />
            </div>
            <NeedsYouFix item={item} needs={needs} profileRevision={profileRevision} onOpenChat={onOpenChat} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** R.10 Needs you (live Figma 3157:106538) as a standalone card that loads its own items. */
export function NeedsYouCard({ client, rabbitId, profileRevision, onFixed, onOpenChat }: {
  client: NeedsYouClient;
  rabbitId: string;
  /** The profile revision a standing grant applies to; omitted, only Grant once is offered. */
  profileRevision?: number;
  onFixed: () => void;
  /** Opens the rabbit's chat for fixes that need a conversation; omitted where the host can't. */
  onOpenChat?: (chatId: string) => void;
}) {
  const needs = useNeedsYou(client, rabbitId, onFixed);
  return <NeedsYouList needs={needs} profileRevision={profileRevision} onOpenChat={onOpenChat} />;
}
