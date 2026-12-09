import { useContext, useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import type { RabbitNeedsYouItem } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { ApprovalReview } from "./ApprovalReview.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";

const FIX_LABEL: Record<RabbitNeedsYouItem["fix"]["kind"], string> = {
  approve: "Approve", answer: "Answer", grant: "Review access", raise_budget: "Raise budget", connect: "Connect",
  start_computer: "Wake its computer", retry_task: "Retry",
};

type Busy = { itemId: string; action: "continue" | "once" | "later" };

/**
 * R.10 Needs you (live Figma 3157:106538): a title, the full action under review, and one-click answers.
 * "Grant and continue" saves the standing Allow the server derived for this rabbit, then approves the call;
 * "Grant once" approves only this call; "Ask me later" hides the item for an hour and approves nothing.
 * The meters refill only after the server confirms (onFixed reloads them).
 */
export function NeedsYouCard({ client, rabbitId, profileRevision, onFixed, onOpenChat }: {
  client: RabbitsClient;
  rabbitId: string;
  /** The profile revision a standing grant applies to; omitted, only Grant once is offered. */
  profileRevision?: number;
  onFixed: () => void;
  /** Opens the rabbit's chat for fixes that need a conversation; omitted where the host can't. */
  onOpenChat?: (chatId: string) => void;
}) {
  const studio = useContext(RabbitStudioPresentation);
  const tone = studio ? "studio" as const : undefined;
  const [items, setItems] = useState<RabbitNeedsYouItem[] | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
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

  const run = async (item: RabbitNeedsYouItem, action: Busy["action"], work: () => Promise<string | null>) => {
    setBusy({ itemId: item.itemId, action });
    setError(null);
    try {
      const failure = await work();
      if (failure) setError(failure);
    } finally {
      setBusy(null);
      setGeneration((value) => value + 1);
    }
  };
  const approveCall = async (item: RabbitNeedsYouItem) => {
    if (!item.fix.interactionId || !item.fix.baseRevision) return;
    await client.approve({ chatId: item.fix.chatId, interactionId: item.fix.interactionId, baseRevision: item.fix.baseRevision });
  };
  const grantOnce = (item: RabbitNeedsYouItem) => run(item, "once", async () => {
    try {
      await approveCall(item);
      onFixed();
      return null;
    } catch (failure: unknown) {
      console.warn("[rabbits] approve failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      return "That approval didn't go through. Try again.";
    }
  });
  const grantAndContinue = (item: RabbitNeedsYouItem, baseRevision: number) => run(item, "continue", async () => {
    try {
      const saved = await client.grantNeed(rabbitId, item.itemId, baseRevision);
      if (!saved.ok) {
        onFixed();
        return "This rabbit's settings changed. Check them, then try again.";
      }
    } catch (failure: unknown) {
      console.warn("[rabbits] grant failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      return "That grant didn't go through. Try again.";
    }
    try {
      await approveCall(item);
      onFixed();
      return null;
    } catch (failure: unknown) {
      console.warn("[rabbits] approve after grant failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      onFixed();
      return "The rule is saved, but this step wasn't approved. Try again.";
    }
  });
  const askLater = (item: RabbitNeedsYouItem) => run(item, "later", async () => {
    try {
      await client.snoozeNeed(rabbitId, item.itemId);
      return null;
    } catch (failure: unknown) {
      console.warn("[rabbits] snooze failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      return "Couldn't put that off. Try again.";
    }
  });

  if (!items || items.length === 0) return null;
  return (
    <section className="matrix-rabbit-needs-you" aria-labelledby="rabbit-needs-you">
      <h2 id="rabbit-needs-you">Needs you</h2>
      {error ? <p className="matrix-rabbit-empty-line" role="alert">{error}</p> : null}
      <ul>
        {items.map((item) => {
          const working = busy?.itemId === item.itemId;
          const review = item.fix.kind === "approve" ? item.fix.review : undefined;
          const grant = review ? item.fix.grant : undefined;
          const standing = grant?.persistent && profileRevision !== undefined ? profileRevision : undefined;
          return (
            <li key={item.itemId}>
              <div>
                <strong>{item.title}</strong>
                {review ? <ApprovalReview review={review} /> : <p>{item.cause}</p>}
              </div>
              {review ? (
                <div className="matrix-rabbit-grant">
                  <div className="matrix-rabbit-grant-strip">
                    <KeyRound aria-hidden="true" size={15} />
                    <span>{grant?.label ?? "Allow this one step"}</span>
                    {standing !== undefined ? (
                      <Button size="sm" tone={tone} disabled={working} onClick={() => void grantAndContinue(item, standing)}>
                        {working && busy?.action === "continue" ? "Granting…" : "Grant and continue"}
                      </Button>
                    ) : (
                      <Button size="sm" tone={tone} disabled={working} onClick={() => void grantOnce(item)}>
                        {working && busy?.action === "once" ? "Approving…" : "Grant once"}
                      </Button>
                    )}
                  </div>
                  <div className="matrix-rabbit-grant-actions">
                    {standing !== undefined ? (
                      <Button size="sm" variant="ghost" tone={tone} disabled={working} onClick={() => void grantOnce(item)}>
                        {working && busy?.action === "once" ? "Approving…" : "Grant once"}
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" tone={tone} disabled={working} onClick={() => void askLater(item)}>Ask me later</Button>
                  </div>
                </div>
              ) : item.fix.kind === "approve" ? (
                // Too large to show here: the owner sees the whole action in its chat before approving.
                onOpenChat ? <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>Review in its chat</button>
                  : <span className="matrix-rabbit-caption">Review it in its chat.</span>
              ) : onOpenChat ? (
                <button type="button" className="matrix-rabbits-primary" onClick={() => onOpenChat(item.fix.chatId)}>{FIX_LABEL[item.fix.kind]}</button>
              ) : <span className="matrix-rabbit-caption">Fix it in its chat.</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
