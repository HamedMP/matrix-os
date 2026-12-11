import { useEffect, useRef, useState } from "react";
import type {
  MessagingBridgeChangedEvent,
  MessagingBridgeConversation,
  MessagingBridgeNetwork,
} from "@matrix-os/contracts/messaging-bridge";
import { bridgeErrorText, isBridgeAbort, type MessagingBridgeClient } from "./bridge-client.js";
import { createClientTxnId, deriveThreadEntries, mergeConversations, mergeFetchedMessages, mergeRefreshedMessages, mergeSentMessage, type ConversationFilter, type MessagePage, type PendingSend } from "./inbox-view.js";
import { ConversationList, type ConversationListState } from "./ConversationList.js";
import { ConversationThread, type ThreadViewState } from "./ConversationThread.js";
import { useMessagingBridgeChanges, type MessagingBridgeSubscribe } from "./use-bridge-changes.js";

type ListState = ConversationListState;
type ListMode = "replace" | "refresh" | "more";

/** One list read runs at a time; `generation` skips reads queued before a `replace`. */
interface ListQueue {
  tail: Promise<void>;
  generation: number;
  controller: AbortController | null;
  refreshQueued: boolean;
}

interface ThreadState extends MessagePage {
  roomId: string;
  loading: boolean;
  loadingOlder: boolean;
  error: string | null;
}

/** A refresh re-reads at most this many pages; deeper conversations load again with Show more. */
const REFRESH_MAX_PAGES = 4;
const EMPTY_LIST: ListState = { items: [], loading: true, loadingMore: false, error: null };

export interface ChatInboxProps {
  client: MessagingBridgeClient;
  networks: MessagingBridgeNetwork[];
  subscribe?: MessagingBridgeSubscribe;
  /** Whether the owner socket is live; `false` polls and refreshes on reconnect. */
  connected?: boolean;
  /** Bumped on every owner socket open; a change refreshes once. */
  connectionEpoch?: number;
  /** No linked account yet: the empty state points at linking. */
  hasAccounts?: boolean;
}

export function ChatInbox({ client, networks, subscribe, connected = true, connectionEpoch = 0, hasAccounts = true }: ChatInboxProps) {
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const [list, setList] = useState<ListState>(EMPTY_LIST);
  /** Mirrors `list` so a queued read sees the depth and cursor that earlier reads left behind. */
  const listState = useRef<ListState>(EMPTY_LIST);
  const [active, setActive] = useState<MessagingBridgeConversation | null>(null);
  const [thread, setThread] = useState<ThreadState | null>(null);
  const [pendingByRoom, setPendingByRoom] = useState<Record<string, PendingSend[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const listRequest = useRef<ListQueue>({ tail: Promise.resolve(), generation: 0, controller: null, refreshQueued: false });
  const threadRequest = useRef<{ generation: number; controller: AbortController | null }>({ generation: 0, controller: null });
  const activeRoom = useRef<string | null>(null);

  useEffect(
    () => () => {
      // A new generation also skips list reads still queued.
      listRequest.current.generation += 1;
      listRequest.current.controller?.abort();
      threadRequest.current.controller?.abort();
    },
    [],
  );

  const updateList = (next: (prev: ListState) => ListState) => {
    listState.current = next(listState.current);
    setList(listState.current);
  };

  /**
   * List reads run one at a time, so a Show more clicked during a refresh continues
   * from the refreshed cursor and a refresh re-reads as deep as Show more reached.
   * `replace` (filter change, retry) aborts the running read and skips queued ones.
   */
  const loadList = (mode: ListMode, nextFilter: ConversationFilter) => {
    const queue = listRequest.current;
    if (mode === "replace") {
      queue.generation += 1;
      queue.controller?.abort();
      updateList(() => EMPTY_LIST);
    } else if (mode === "refresh") {
      // A refresh still waiting will read everything this one would.
      if (queue.refreshQueued) return;
      queue.refreshQueued = true;
    } else {
      updateList((prev) => ({ ...prev, loadingMore: true, error: null }));
    }
    const generation = queue.generation;
    // runList reports its own failures; this catch only keeps one unexpected throw from stalling the queue.
    queue.tail = queue.tail.then(() => runList(mode, nextFilter, generation)).catch((error: unknown) => {
      console.warn("[messaging] Conversation list read failed", error instanceof Error ? error.name : "UnknownError");
    });
  };

  const runList = async (mode: ListMode, nextFilter: ConversationFilter, generation: number) => {
    const queue = listRequest.current;
    if (mode === "refresh") queue.refreshQueued = false;
    if (queue.generation !== generation) return;
    const controller = new AbortController();
    queue.controller = controller;
    const settled = (prev: ListState) => (mode === "more" ? false : prev.loadingMore);
    const query = (pageCursor?: string) => ({ ...(nextFilter === "all" ? {} : { network: nextFilter }), ...(pageCursor ? { cursor: pageCursor } : {}) });
    try {
      const loaded = listState.current;
      if (mode === "more" && !loaded.nextCursor) {
        updateList((prev) => ({ ...prev, loadingMore: false }));
        return;
      }
      let page = await client.conversations(query(mode === "more" ? loaded.nextCursor : undefined), controller.signal);
      if (mode === "refresh") {
        // Offset cursors shift when conversations arrive anywhere, so merging page one can skip
        // some: re-read from the top as deep as loaded (bounded) and replace list and cursor.
        let items = page.items;
        for (let pages = 1; page.nextCursor && items.length < loaded.items.length && pages < REFRESH_MAX_PAGES; pages += 1) {
          page = await client.conversations(query(page.nextCursor), controller.signal);
          items = mergeConversations(items, page.items);
        }
        page = { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
      }
      if (queue.generation !== generation) return;
      updateList((prev) => ({
        items: mode === "more" ? mergeConversations(prev.items, page.items) : page.items,
        nextCursor: page.nextCursor,
        loading: false,
        loadingMore: settled(prev),
        error: null,
      }));
    } catch (error: unknown) {
      if (isBridgeAbort(error) || queue.generation !== generation) return;
      updateList((prev) => ({ ...prev, loading: false, loadingMore: settled(prev), error: bridgeErrorText(error) }));
    }
  };

  const loadThread = async (roomId: string, mode: "open" | "refresh" | "older", cursor?: string) => {
    if (mode === "older" && !cursor) return;
    if (mode !== "older") threadRequest.current.controller?.abort();
    const controller = new AbortController();
    const generation = mode === "older" ? threadRequest.current.generation : threadRequest.current.generation + 1;
    threadRequest.current = { generation, controller };
    if (mode === "open") setThread({ roomId, items: [], loading: true, loadingOlder: false, error: null });
    if (mode === "older") setThread((prev) => (prev && prev.roomId === roomId ? { ...prev, loadingOlder: true, error: null } : prev));
    try {
      const page = await client.messages(roomId, cursor ? { cursor } : {}, controller.signal);
      if (threadRequest.current.generation !== generation || activeRoom.current !== roomId) return;
      setThread((prev) => {
        const base = prev && prev.roomId === roomId ? prev : { roomId, items: [], loading: false, loadingOlder: false, error: null };
        // A refresh that finished meanwhile replaced the cursor this older page started from: drop the page.
        if (mode === "older" && base.nextCursor !== cursor) return { ...base, loadingOlder: false };
        const merged = mode === "refresh" ? mergeRefreshedMessages(base, page) : mergeFetchedMessages(base, page);
        return { roomId, ...merged, loading: false, loadingOlder: false, error: null };
      });
    } catch (error: unknown) {
      if (isBridgeAbort(error) || threadRequest.current.generation !== generation || activeRoom.current !== roomId) return;
      setThread((prev) => (prev && prev.roomId === roomId ? { ...prev, loading: false, loadingOlder: false, error: bridgeErrorText(error) } : prev));
    }
  };

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one bootstrap read of page one on mount, bounded by the client's 10 s timeout and aborted on unmount; later reads are driven by user actions and owner-socket change events
  useEffect(() => {
    loadList("replace", "all");
    // react-doctor-disable-next-line react-doctor/exhaustive-deps -- mount-only bootstrap; loadList reads refs and the client, which is fixed for this mount
  }, []);

  useMessagingBridgeChanges(subscribe, (event: MessagingBridgeChangedEvent | null) => {
    loadList("refresh", filter);
    const roomId = activeRoom.current;
    if (!roomId) return;
    if (event === null || (event.scope === "messages" && (!event.roomId || event.roomId === roomId))) {
      void loadThread(roomId, "refresh");
    }
  }, true, connected, connectionEpoch);

  const chooseFilter = (next: ConversationFilter) => {
    if (next === filter) return;
    setFilter(next);
    loadList("replace", next);
  };

  const openConversation = (conversation: MessagingBridgeConversation) => {
    activeRoom.current = conversation.roomId;
    setActive(conversation);
    void loadThread(conversation.roomId, "open");
  };

  const closeConversation = () => {
    activeRoom.current = null;
    threadRequest.current.controller?.abort();
    threadRequest.current = { generation: threadRequest.current.generation + 1, controller: null };
    setActive(null);
    setThread(null);
  };

  /** Inserts or updates one local send; `null` removes it. */
  const setPendingSend = (roomId: string, clientTxnId: string, next: PendingSend | null) => {
    setPendingByRoom((prev) => {
      const current = prev[roomId] ?? [];
      if (!next) return { ...prev, [roomId]: current.filter((item) => item.clientTxnId !== clientTxnId) };
      const exists = current.some((item) => item.clientTxnId === clientTxnId);
      return { ...prev, [roomId]: exists ? current.map((item) => (item.clientTxnId === clientTxnId ? next : item)) : [...current, next] };
    });
  };

  const deliver = async (roomId: string, pending: PendingSend) => {
    setPendingSend(roomId, pending.clientTxnId, { ...pending, state: "sending" });
    try {
      const sent = await client.send(roomId, { body: pending.body, clientTxnId: pending.clientTxnId });
      if (sent.delivery === "failed") {
        setPendingSend(roomId, pending.clientTxnId, { ...pending, state: "failed" });
        return;
      }
      if (activeRoom.current === roomId) {
        setThread((prev) => (prev && prev.roomId === roomId ? { ...prev, ...mergeSentMessage(prev, sent) } : prev));
      }
      // The server now holds this message; the thread shows its copy from here on.
      setPendingSend(roomId, pending.clientTxnId, null);
    } catch (error: unknown) {
      console.warn("[messaging] Send failed", error instanceof Error ? error.name : "UnknownError");
      setPendingSend(roomId, pending.clientTxnId, { ...pending, state: "failed" });
    }
  };

  const send = (roomId: string) => {
    const body = (drafts[roomId] ?? "").trim();
    if (!body) return;
    setDrafts((prev) => ({ ...prev, [roomId]: "" }));
    void deliver(roomId, { clientTxnId: createClientTxnId(), body, state: "sending", createdAt: new Date().toISOString() });
  };

  const activeRoomId = active?.roomId ?? null;
  const activeConversation = active ? (list.items.find((item) => item.roomId === active.roomId) ?? active) : null;
  if (activeRoomId && activeConversation) {
    const serverItems = thread?.roomId === activeRoomId ? thread.items : [];
    return (
      <div className="ph-no-capture">
        <ConversationThread
          conversation={activeConversation}
          entries={deriveThreadEntries(serverItems, pendingByRoom[activeRoomId] ?? [])}
          view={threadView(thread, activeRoomId)}
          draft={drafts[activeRoomId] ?? ""}
          onDraftChange={(value) => setDrafts((prev) => ({ ...prev, [activeRoomId]: value }))}
          onSend={() => send(activeRoomId)}
          onRetry={(pending) => { void deliver(activeRoomId, pending); }}
          onBack={closeConversation}
          onLoadOlder={() => { void loadThread(activeRoomId, "older", thread?.nextCursor); }}
          onReload={() => { void loadThread(activeRoomId, "open"); }}
        />
      </div>
    );
  }

  return (
    <ConversationList
      networks={networks}
      hasAccounts={hasAccounts}
      filter={filter}
      list={list}
      onFilter={chooseFilter}
      onOpen={openConversation}
      onRetry={() => loadList("replace", filter)}
      onMore={() => loadList("more", filter)}
    />
  );
}

function threadView(thread: ThreadState | null, roomId: string): ThreadViewState {
  if (thread?.roomId !== roomId) return { loading: true, loadingOlder: false, error: null, hasOlder: false };
  return { loading: thread.loading, loadingOlder: thread.loadingOlder, error: thread.error, hasOlder: Boolean(thread.nextCursor) };
}
