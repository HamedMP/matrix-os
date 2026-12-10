import type { AttentionAction, AttentionItemRef } from "@matrix-os/contracts/studio";
import { snoozedMessage } from "../model/attention-snooze.js";

/**
 * One attention action with its toast and Undo (attention-shelves spec), shared by the Inbox rows and the sidebar row
 * menus. App copy only: a server error never reaches the person, and no toast names the item.
 */

/** Hosts adapt their toaster (sonner: `toast(text, { action })`, `toast.error(text)`). */
export interface AttentionNotify {
  message(text: string, options?: { action?: { label: string; onClick: () => void } }): void;
  error(text: string): void;
}

export type AttentionResult = { ok: true; eventId: string | null } | { ok: false; reason: "conflict" | "invalid" | "failed" };

export interface AttentionWriter {
  set(ref: AttentionItemRef, action: AttentionAction): Promise<AttentionResult>;
  undo(eventId: string): Promise<AttentionResult>;
}

export const ATTENTION_UNDO_CONFLICT = "That changed since. Nothing was undone.";
export const ATTENTION_UNDO_FAILED = "Couldn't undo that. Try again.";

const DONE: Record<Exclude<AttentionAction["type"], "snooze">, string> = {
  wake: "Woken", settle: "Settled", unsettle: "Moved back to Done", archive: "Archived", unarchive: "Unarchived",
};
const FAILED: Record<AttentionAction["type"], string> = {
  snooze: "Couldn't snooze this. Try again.",
  wake: "Couldn't wake this. Try again.",
  settle: "Couldn't settle this. Try again.",
  unsettle: "Couldn't move this back. Try again.",
  archive: "Couldn't archive this. Try again.",
  unarchive: "Couldn't unarchive this. Try again.",
};

/** Runs the action; on a change, a toast with Undo. A no-op (nothing changed) shows nothing. */
export async function runAttentionAction(writer: AttentionWriter, ref: AttentionItemRef, action: AttentionAction, notify: AttentionNotify | undefined, nowMs = Date.now()): Promise<AttentionResult> {
  const result = await writer.set(ref, action);
  if (!result.ok) {
    notify?.error(FAILED[action.type]);
    return result;
  }
  const eventId = result.eventId;
  if (!eventId) return result;
  const text = action.type === "snooze" ? snoozedMessage(action.until, nowMs) : DONE[action.type];
  notify?.message(text, {
    action: {
      label: "Undo",
      onClick: () => {
        void writer.undo(eventId).then((undone) => {
          if (undone.ok) return;
          notify.error(undone.reason === "conflict" ? ATTENTION_UNDO_CONFLICT : ATTENTION_UNDO_FAILED);
        });
      },
    },
  });
  return result;
}
