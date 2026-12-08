import { useEffect, useState } from "react";
import type { RabbitNeedsYouItem } from "@matrix-os/contracts/rabbits";
import { ApprovalReview } from "./ApprovalReview.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

const FIX_LABEL: Record<RabbitNeedsYouItem["fix"]["kind"], string> = {
  approve: "Approve", answer: "Answer", grant: "Review access", raise_budget: "Raise budget", connect: "Connect",
  start_computer: "Wake its computer", retry_task: "Retry",
};

/**
 * R.10 Needs you: a title, a cause and exactly one primary fix per item.
 * The meters refill only after the server confirms (onFixed reloads them).
 */
export function NeedsYouCard({ client, rabbitId, onFixed, onOpenChat }: {
  client: RabbitsClient;
  rabbitId: string;
  onFixed: () => void;
  /** Opens the rabbit's chat for fixes that need a conversation; omitted where the host can't. */
  onOpenChat?: (chatId: string) => void;
}) {
  const [items, setItems] = useState<RabbitNeedsYouItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let cancelled = false;
    client.needsYou(rabbitId).then(
      (list) => { if (!cancelled) setItems(list); },
      (failure: unknown) => {
        console.warn("[rabbits] needs items unavailable", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
        if (!cancelled) setItems([]);
      },
    );
    return () => { cancelled = true; };
  }, [client, rabbitId, generation]);

  const approve = async (item: RabbitNeedsYouItem) => {
    if (!item.fix.interactionId || !item.fix.baseRevision || !item.fix.review) return;
    setBusy(item.itemId);
    setError(null);
    try {
      await client.approve({ chatId: item.fix.chatId, interactionId: item.fix.interactionId, baseRevision: item.fix.baseRevision });
      setGeneration((value) => value + 1);
      onFixed();
    } catch (failure: unknown) {
      console.warn("[rabbits] approve failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      setError("That approval didn't go through. Try again.");
      setGeneration((value) => value + 1);
    } finally {
      setBusy(null);
    }
  };

  if (!items || items.length === 0) return null;
  return (
    <section className="matrix-rabbit-needs-you" aria-labelledby="rabbit-needs-you">
      <h2 id="rabbit-needs-you">Needs you</h2>
      {error ? <p className="matrix-rabbit-empty-line" role="alert">{error}</p> : null}
      <ul>
        {items.map((item) => (
          <li key={item.itemId}>
            <div>
              <strong>{item.title}</strong>
              {item.fix.kind === "approve" && item.fix.review ? <ApprovalReview review={item.fix.review} /> : <p>{item.cause}</p>}
            </div>
            {item.fix.kind === "approve" && item.fix.review ? (
              <button type="button" className="matrix-rabbits-primary" disabled={busy === item.itemId} onClick={() => void approve(item)}>
                {busy === item.itemId ? "Approving…" : FIX_LABEL.approve}
              </button>
            ) : item.fix.kind === "approve" ? (
              // Too large to show here: the owner sees the whole action in its chat before approving.
              onOpenChat ? <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>Review in its chat</button>
                : <span className="matrix-rabbit-caption">Review it in its chat.</span>
            ) : onOpenChat ? (
              <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>{FIX_LABEL[item.fix.kind]}</button>
            ) : <span className="matrix-rabbit-caption">Fix it in its chat.</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
