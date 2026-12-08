import type { MailStore } from "../model";

type SendStore = Pick<MailStore, "getSnapshot" | "sendDraft">;

/** The owner must activate Send or the confirmation button. */
export async function sendComposedDraft(store: SendStore, localId: string, trigger: { kind: "click" }): Promise<"sent" | "failed" | "refused"> {
  if (trigger?.kind !== "click") return "refused";
  const draft = store.getSnapshot().drafts[localId];
  if (!draft || draft.sending) return "refused";
  return await store.sendDraft(localId, draft.revision) ? "sent" : "failed";
}
