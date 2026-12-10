import { useMemo, type ReactNode } from "react";
import { buildInboxModel, INBOX_SECTION_IDS, type InboxItem } from "../model/inbox-model.js";
import { useInboxRowActions } from "./inbox-row-actions.js";
import type { StudioScopePageHost } from "./scope-page-open.js";
import type { ScopeRowsActions } from "./ScopePageRows.js";
import type { StudioInboxHost } from "./StudioInbox.js";

export interface ScopePageRowActions extends Pick<ScopeRowsActions, "actionsFor" | "detailFor"> {
  /** The open logs panel (Open logs), rendered by the page surface. */
  panel: ReactNode;
}

const NONE: ScopePageRowActions = { panel: null };

/**
 * The space and computer pages' per-row actions: a page row offers exactly what its Inbox row offers. The items come
 * from the Inbox model over the same sources (a page row and its Inbox item share the sidebar row key), and the actions
 * from the Inbox's own builders over the host's adapters; Open goes through the page host's sidebar row opener.
 */
export function useScopePageRowActions(host: StudioScopePageHost | null): ScopePageRowActions {
  const source = host?.rowActions ?? null;
  const sources = host?.sources;
  const onOpen = host?.onOpen;
  const idleShelfDays = host?.config?.idleShelfDays;
  const inboxHost = useMemo<StudioInboxHost | null>(
    () => (source && sources && onOpen ? { ...source, sources, onOpen: (item) => onOpen(item.row) } : null),
    [source, sources, onOpen],
  );
  const model = useMemo(
    () => (inboxHost ? buildInboxModel(inboxHost.sources, idleShelfDays === undefined ? {} : { idleSettleDays: idleShelfDays }) : null),
    [inboxHost, idleShelfDays],
  );
  const items = useMemo(() => {
    const byRow = new Map<string, InboxItem>();
    if (model) for (const id of INBOX_SECTION_IDS) for (const item of model.sections[id].items) byRow.set(item.row.key, item);
    return byRow;
  }, [model]);
  const { actionsFor, detailFor, panel } = useInboxRowActions(inboxHost, model);
  return useMemo(() => (inboxHost ? {
    actionsFor: (row) => { const item = items.get(row.key); return item ? actionsFor(item) : []; },
    detailFor: (row) => { const item = items.get(row.key); return item ? detailFor(item) : null; },
    panel,
  } : NONE), [inboxHost, items, actionsFor, detailFor, panel]);
}
