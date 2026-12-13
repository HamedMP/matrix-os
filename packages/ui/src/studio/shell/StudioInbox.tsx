import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Archive } from "lucide-react";
import { attentionItemKey, type AttentionItemRef, type AttentionState } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { PageTabs } from "../primitives/PageTab.js";
import { StudioInboxContext, openStudioInbox, readInboxRequest, subscribeInboxRequest, type InboxShelf, type StudioInboxHost } from "./studio-inbox-navigation.js";

const SHELVES = [{ id: "settled", label: "Settled today" }, { id: "archive", label: "Archive" }] as const;
const PAGE_SIZE = 50;
const HISTORY_LIMIT = 500;
function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

const kindNames: Record<AttentionItemRef["kind"], string> = { chat: "chat", terminal: "terminal", agent: "agent", "native-terminal": "terminal" };
const reasonNames = { visit: "Opened", "pr-merged": "PR merged", idle: "Idle", manual: "Settled" } as const;

interface HistoryPage { states: AttentionState[]; nextCursor: string | null; capped?: boolean }
const EMPTY_PAGE: HistoryPage = { states: [], nextCursor: null };
const INITIAL_HISTORY = { page: EMPTY_PAGE, cursor: null as string | null, loading: true, error: false, retry: 0 };
type History = typeof INITIAL_HISTORY;

function InboxHistory({ host, shelf }: { host: StudioInboxHost; shelf: InboxShelf }) {
  const { list } = host.attention;
  const [read, setRead] = useState<{ list: typeof list; history: History } | null>(null);
  // A new signal or port supplies a new list function, even for the same owner.
  const { page, cursor, loading, error, retry } = read?.list === list ? read.history : INITIAL_HISTORY;
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const input = shelf === "archive" ? { shelf: "archived" as const, limit: PAGE_SIZE }
      : { shelf: "settled" as const, since: startOfToday(), limit: PAGE_SIZE };
    void list(cursor ? { ...input, cursor } : input, signal).then((result) => {
      if (signal.aborted) return;
      setRead((previous) => {
        const history = previous?.list === list ? previous.history : INITIAL_HISTORY;
        const received = cursor ? [...history.page.states, ...result.states] : result.states;
        const states = received.slice(0, HISTORY_LIMIT);
        const capped = received.length > HISTORY_LIMIT || (states.length >= HISTORY_LIMIT && result.nextCursor !== null);
        return { list, history: { ...history, page: { states, capped, nextCursor: capped ? null : result.nextCursor }, loading: false, error: false } };
      });
    }, (failure: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio-attention] History unavailable", failure instanceof Error ? failure.name : "UnknownError");
      setRead((previous) => ({ list, history: { ...(previous?.list === list ? previous.history : INITIAL_HISTORY), loading: false, error: true } }));
    });
    return () => controller.abort();
  }, [shelf, list, cursor, retry]);
  const label = shelf === "archive" ? "Archive" : "Settled today";
  return <section aria-label={label}>
    {loading ? <p role="status">Loading {label.toLowerCase()}…</p> : null}
    {error ? <div><p role="status">Couldn’t load {label.toLowerCase()}.</p><Button tone="studio" variant="outline" size="sm" onClick={() => {
      setRead({ list, history: { page, cursor, loading: true, error: false, retry: retry + 1 } });
    }}>Retry</Button></div> : null}
    {!loading && !error && !page.states.length ? <p>{shelf === "archive" ? "Nothing archived" : "Nothing settled today"}</p> : null}
    {page.states.length > 0 ? <ul className="st-owner-space-list" aria-label={label}>
      {page.states.map(({ item, settleReason }) => <li key={attentionItemKey(item)} className="st-row">
        <span className="st-row-label">{host.titleFor?.(item) ?? `${shelf === "archive" ? "Archived" : "Settled"} ${kindNames[item.kind]}`}</span>
        {shelf === "settled" && settleReason ? <span className="st-row-meta">{reasonNames[settleReason]}</span> : null}
      </li>)}
    </ul> : null}
    {page.capped ? <p>Showing the {HISTORY_LIMIT} most recent entries.</p> : null}
    {page.nextCursor && !loading && !error ? <Button tone="studio" variant="outline" size="sm" onClick={() => {
      setRead({ list, history: { page, cursor: page.nextCursor, loading: true, error: false, retry } });
    }}>Show more</Button> : null}
  </section>;
}

function InboxShelves({ host, initialShelf }: { host: StudioInboxHost; initialShelf: InboxShelf }) {
  const [shelf, setShelf] = useState(initialShelf);
  return <section className="st-owner-space-page st-inbox-scroll st-focus ph-no-capture" aria-label="Inbox" tabIndex={0}>
    <h1>Inbox</h1>
    <PageTabs label="Inbox shelves" items={SHELVES} value={shelf} onChange={(next) => setShelf(next === "settled" ? "settled" : "archive")} />
    <InboxHistory key={`${shelf}:${host.attention.revision}`} host={host} shelf={shelf} />
  </section>;
}

export function StudioInboxSurface() {
  const host = useContext(StudioInboxContext);
  const request = useSyncExternalStore(subscribeInboxRequest, readInboxRequest, readInboxRequest);
  if (!host) return <p className="st-owner-space-page" role="status">Inbox unavailable</p>;
  return <InboxShelves key={`${host.attention.ownerKey}:${request.generation}`} host={host} initialShelf={request.shelf} />;
}

export function StudioArchiveEntry({ count, selected }: { count: number; selected: boolean }) {
  if (count === 0) return null;
  return <div role="tree" aria-label="Attention">
    <button className="st-row" type="button" role="treeitem" aria-label={`Archive, ${count}`} aria-selected={selected} onClick={() => openStudioInbox("archive")}>
      <Archive aria-hidden strokeWidth={1.75} /><span className="st-row-label">Archive</span><span className="st-row-meta">{count}</span>
    </button>
  </div>;
}
