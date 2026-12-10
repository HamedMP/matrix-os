"use client";
import { useCallback, useState } from "react";
import type { ChatNavigationRecord } from "@matrix-os/ui";

/** A Chat whose detail answered not-found, with the list that was current when it did. */
type Rejection = { id: string; list: readonly ChatNavigationRecord[] };
type Selection = { scope: object; id?: string; explicit: boolean; rejected: Rejection[]; missing?: object };
/** Stable owner/runtime scope preserves intent through token/epoch recovery.
 * Cache restoration is provisional; explicit choices never follow list membership.
 * A not-found detail hides that Chat only until a later fresh list still contains it,
 * so a gateway restart that answers 404 cannot hide Chats for the whole session. */
export function useCanonicalChatSelection({ scope, candidates, authoritativeItems, fresh, truncated, missing, initialExplicit }: {
  scope: object;
  candidates: readonly ChatNavigationRecord[];
  authoritativeItems: readonly ChatNavigationRecord[];
  fresh: boolean;
  truncated: boolean;
  /** The current not-found detail failure; a new object for each failure. */
  missing?: { chatId: string };
  initialExplicit: boolean;
}) {
  const [selection, setSelection] = useState<Selection>({ scope, explicit: initialExplicit, rejected: [] });
  const current: Selection = selection.scope === scope ? selection : { scope, explicit: initialExplicit, rejected: [] };
  let rejected = current.rejected;
  // Bound rejected cache entries to the same 1,000-row navigation window.
  if (missing && missing !== current.missing && !rejected.some(entry => entry.id === missing.chatId)) {
    rejected = [...rejected.slice(-999), { id: missing.chatId, list: authoritativeItems }];
  }
  if (fresh) {
    const kept = rejected.filter(entry => entry.list === authoritativeItems || !authoritativeItems.some(item => item.chat.id === entry.id));
    if (kept.length !== rejected.length) rejected = kept;
  }
  const isRejected = (id: string) => rejected.some(entry => entry.id === id);
  const removed = current.id !== undefined && (isRejected(current.id)
    || (fresh && !truncated && !authoritativeItems.some(item => item.chat.id === current.id)));
  const id = !current.explicit && (!current.id || removed)
    ? candidates.find(item => !isRejected(item.chat.id))?.chat.id : current.id;
  // Guarded render adjustment prevents a stale selection reaching detail effects.
  if (selection.scope !== scope || selection.id !== id || current.rejected !== rejected || current.missing !== missing) {
    setSelection({ ...current, id, rejected, missing });
  }
  const select = useCallback((id: string | undefined) => setSelection(previous => ({
    scope, id, explicit: true, rejected: previous.scope === scope ? previous.rejected : [], missing: previous.missing,
  })), [scope]);
  return [id, select] as const;
}
