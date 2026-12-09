import { useEffect, useState } from "react";
import type { RabbitNeedsYouItem } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

export type NeedsYouBusy = { itemId: string; action: "continue" | "once" | "later" };
export type NeedsYouClient = Pick<RabbitsClient, "needsYou" | "approve" | "grantNeed" | "snoozeNeed">;

/**
 * R.10 Needs you items and their one-click answers, shared by the focused card and the profile list.
 * "Grant and continue" saves the standing Allow the server derived for this rabbit, then approves the call;
 * "Grant once" approves only this call; "Ask me later" hides the item for an hour and approves nothing.
 * The meters refill only after the server confirms (onFixed reloads them).
 */
export function useNeedsYou(client: NeedsYouClient, rabbitId: string, onFixed: () => void) {
  const [items, setItems] = useState<RabbitNeedsYouItem[] | null>(null);
  const [busy, setBusy] = useState<NeedsYouBusy | null>(null);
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

  const run = async (item: RabbitNeedsYouItem, action: NeedsYouBusy["action"], work: () => Promise<string | null>) => {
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
  return { items, busy, error, grantOnce, grantAndContinue, askLater };
}

export type NeedsYouState = ReturnType<typeof useNeedsYou>;
