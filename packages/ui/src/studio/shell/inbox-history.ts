import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ATTENTION_MAX_PAGE, type AttentionState } from "@matrix-os/contracts/studio";
import { inboxHistoryItems } from "../model/inbox-model.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import type { StudioAttention } from "./studio-attention.js";
import type { InboxHistoryView } from "./StudioInbox.js";

/**
 * Settled today and Archive history for the Inbox (studio.attention.list): Settled today reads the settled shelf
 * since local midnight; Archive pages the archived shelf with its cursor ("Show more"). Both reread when the
 * attention source changes (own writes, focus), keeping as many rows as were shown (at most one contract page).
 * A failed read keeps the rows already shown and flags the view; the page shows app copy only.
 */

export const INBOX_HISTORY_PAGE = 50;
/** Rows kept per shelf in memory (Show more stops growing past this). */
export const INBOX_HISTORY_CAP = 1_000;

type Shelf = "settled" | "archive";
interface PageState { states: AttentionState[]; cursor: string | null; loading: boolean; failed: boolean }
const EMPTY: PageState = { states: [], cursor: null, loading: false, failed: false };

/** Local midnight today, as the `since` of Settled today. */
export function localMidnightIso(nowMs: number): string {
  const now = new Date(nowMs);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

export function useInboxHistory(attention: StudioAttention | null, sources: SidebarSources | null, includeArchive = true): {
  settled: InboxHistoryView; archive: InboxHistoryView; showMore: (shelf: Shelf) => void;
} {
  const [pages, setPages] = useState<Record<Shelf, PageState>>({ settled: EMPTY, archive: EMPTY });
  const seq = useRef<Record<Shelf, number>>({ settled: 0, archive: 0 });
  const shown = useRef<Record<Shelf, number>>({ settled: 0, archive: 0 });
  const list = attention?.list;
  const version = attention?.version ?? 0;

  const load = useCallback((shelf: Shelf, more: boolean, cursor: string | null) => {
    if (!list) return;
    const mine = ++seq.current[shelf];
    const limit = more ? INBOX_HISTORY_PAGE : Math.min(ATTENTION_MAX_PAGE, Math.max(INBOX_HISTORY_PAGE, shown.current[shelf]));
    setPages((current) => ({ ...current, [shelf]: { ...current[shelf], loading: true } }));
    const input = shelf === "settled"
      ? { shelf: "settled" as const, since: localMidnightIso(Date.now()), limit, ...(more && cursor ? { cursor } : {}) }
      : { shelf: "archived" as const, limit, ...(more && cursor ? { cursor } : {}) };
    void list(input).then((page) => {
      if (mine !== seq.current[shelf]) return;
      setPages((current) => {
        const before = current[shelf];
        if (!page) return { ...current, [shelf]: { ...before, loading: false, failed: true } };
        const states = (more ? [...before.states, ...page.states] : page.states).slice(0, INBOX_HISTORY_CAP);
        shown.current[shelf] = states.length;
        const cursorNext = states.length >= INBOX_HISTORY_CAP ? null : page.nextCursor;
        return { ...current, [shelf]: { states, cursor: cursorNext, loading: false, failed: false } };
      });
    });
  }, [list]);

  useEffect(() => {
    if (!list) { setPages({ settled: EMPTY, archive: EMPTY }); return; }
    load("settled", false, null);
    if (includeArchive) load("archive", false, null);
  }, [list, version, load, includeArchive]);

  const pagesRef = useRef(pages);
  useEffect(() => { pagesRef.current = pages; }, [pages]);
  const showMore = useCallback((shelf: Shelf) => {
    const page = pagesRef.current[shelf];
    if (page.cursor && !page.loading) load(shelf, true, page.cursor);
  }, [load]);

  return useMemo(() => {
    const view = (shelf: Shelf): InboxHistoryView => {
      const page = pages[shelf];
      const items = sources ? inboxHistoryItems(sources, page.states, { now: Date.now(), shelf: shelf === "settled" ? "settled" : "archived" }) : [];
      return { items, hasMore: Boolean(page.cursor), loading: page.loading, failed: page.failed };
    };
    return { settled: view("settled"), archive: view("archive"), showMore };
  }, [pages, sources, showMore]);
}
