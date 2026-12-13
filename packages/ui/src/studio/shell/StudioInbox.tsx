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

type History = { states: AttentionState[]; nextCursor: string | null };
const EMPTY_HISTORY: History = { states: [], nextCursor: null };

function InboxHistory({ host, shelf }: { host: StudioInboxHost; shelf: InboxShelf }) {
  const { list } = host.attention;
  const [cursor, setCursor] = useState<string | null>(null);
  const [history, setHistory] = useState<History>(EMPTY_HISTORY);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const input = shelf === "archive" ? { shelf: "archived" as const, limit: PAGE_SIZE }
      : { shelf: "settled" as const, since: startOfToday(), limit: PAGE_SIZE };
    void list(cursor ? { ...input, cursor } : input, signal).then((page) => {
      if (signal.aborted) return;
      setHistory((previous) => {
        const states = (cursor ? [...previous.states, ...page.states] : page.states).slice(0, HISTORY_LIMIT);
        return { states, nextCursor: states.length < HISTORY_LIMIT ? page.nextCursor : null };
      });
      setLoading(false);
      setError(false);
    }, (failure: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio-attention] History unavailable", failure instanceof Error ? failure.name : "UnknownError");
      setError(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [shelf, list, cursor, retry]);
  const label = shelf === "archive" ? "Archive" : "Settled today";
  return <section aria-label={label}>
    {loading ? <p role="status">Loading {label.toLowerCase()}…</p> : null}
    {error ? <div><p role="status">Couldn’t load {label.toLowerCase()}.</p><Button tone="studio" variant="outline" size="sm" onClick={() => {
      setLoading(true); setError(false); setRetry((value) => value + 1);
    }}>Retry</Button></div> : null}
    {!loading && !error && !history.states.length ? <p>{shelf === "archive" ? "Nothing archived" : "Nothing settled today"}</p> : null}
    {history.states.length > 0 ? <ul className="st-owner-space-list" aria-label={label}>
      {history.states.map(({ item, settleReason }) => <li key={attentionItemKey(item)} className="st-row">
        <span className="st-row-label">{host.titleFor?.(item) ?? `${shelf === "archive" ? "Archived" : "Settled"} ${kindNames[item.kind]}`}</span>
        {shelf === "settled" && settleReason ? <span className="st-row-meta">{reasonNames[settleReason]}</span> : null}
      </li>)}
    </ul> : null}
    {history.nextCursor && !loading && !error ? <Button tone="studio" variant="outline" size="sm" onClick={() => {
      setLoading(true); setCursor(history.nextCursor);
    }}>Show more</Button> : null}
  </section>;
}

function InboxShelves({ host, initialShelf }: { host: StudioInboxHost; initialShelf: InboxShelf }) {
  const [shelf, setShelf] = useState(initialShelf);
  return <section className="st-owner-space-page ph-no-capture">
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
