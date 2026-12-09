import type { MatrixClient } from "@matrix-os/client";
import type { CanonicalChatRecord, CanonicalChatTransportFrame, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { useEffect } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { chatErrorMessage, ChatRequestError, computerBase, createChatApi, type ChatApi } from "./api";
import { applyAdmission, applyContent } from "./merge";
import type { ChatDetail } from "./transcript";

/**
 * Chat state shared by every chat tab, the sidebar rows and the history panel. Records come
 * from the chat list and from stream frames; details are loaded per open chat. Bounded.
 */
const MAX_DETAILS = 24;
const MAX_APIS = 16;

interface DetailEntry { slot: string; detail: ChatDetail }
interface CatalogEntry { catalog: CanonicalProviderCatalog | null; error: string | null; loading: boolean; keyless: ReadonlySet<string> }
const NO_KEYLESS: ReadonlySet<string> = new Set();

interface ChatState {
  records: Record<string, { slot: string; record: CanonicalChatRecord }>;
  /** Per computer: the active list has loaded once (rows show without a spinner after that). */
  listLoaded: Record<string, boolean>;
  listError: string | null;
  /** Per computer: archived chats, loaded when the history panel shows Archived. */
  archived: Record<string, readonly CanonicalChatRecord[]>;
  /** Per computer: master chat ids (they live in their own tab, not in the session tree). */
  masters: Record<string, readonly string[]>;
  details: Record<string, DetailEntry>;
  detailErrors: Record<string, string>;
  catalogs: Record<string, CatalogEntry>;
}

export const useChatStore = create<ChatState>(() => ({
  records: {}, listLoaded: {}, listError: null, archived: {}, masters: {}, details: {}, detailErrors: {}, catalogs: {},
}));

/** Applies a record a write returned (rename, pin, archive, move) everywhere it shows. */
export function putRecord(slot: string, record: CanonicalChatRecord) {
  const state = useChatStore.getState();
  const records = { ...state.records, [record.chat.id]: { slot, record } };
  const details = state.details[record.chat.id]
    ? { ...state.details, [record.chat.id]: { slot, detail: { ...state.details[record.chat.id]!.detail, record } } }
    : state.details;
  const archivedList = (state.archived[slot] ?? []).filter((candidate) => candidate.chat.id !== record.chat.id);
  const archived = { ...state.archived, [slot]: record.chat.lifecycle === "archived" ? [record, ...archivedList] : archivedList };
  useChatStore.setState({ records, details, archived });
}

/** Forgets a chat that was deleted on the server. */
export function dropRecord(slot: string, chatId: string) {
  const state = useChatStore.getState();
  const { [chatId]: _record, ...records } = state.records;
  const { [chatId]: _detail, ...details } = state.details;
  const archived = { ...state.archived, [slot]: (state.archived[slot] ?? []).filter((record) => record.chat.id !== chatId) };
  useChatStore.setState({ records, details, archived });
}

export async function loadArchived(client: MatrixClient, slot: string) {
  try {
    const page = await chatApi(client, slot).listArchived();
    useChatStore.setState({ archived: { ...useChatStore.getState().archived, [slot]: page.items } });
  } catch (error: unknown) {
    console.warn("[chat] archived list failed", error instanceof Error ? error.name : "UnknownError");
    useChatStore.setState({ archived: { ...useChatStore.getState().archived, [slot]: useChatStore.getState().archived[slot] ?? [] } });
  }
}

export async function loadMasters(client: MatrixClient, slot: string) {
  try {
    const page = await chatApi(client, slot).masters();
    useChatStore.setState({ masters: { ...useChatStore.getState().masters, [slot]: page.masters.map((master) => master.record.chat.id) } });
  } catch (error: unknown) {
    console.warn("[chat] master list failed", error instanceof Error ? error.name : "UnknownError");
  }
}

export function noteMaster(slot: string, chatId: string) {
  const current = useChatStore.getState().masters[slot] ?? [];
  if (!current.includes(chatId)) useChatStore.setState({ masters: { ...useChatStore.getState().masters, [slot]: [...current, chatId] } });
}

const slotKey = (slot: string | null) => slot ?? "primary";
const apis = new Map<string, ChatApi>();
export function chatApi(client: MatrixClient, slot: string | null): ChatApi {
  const key = slotKey(slot);
  let api = apis.get(key);
  if (!api) {
    api = createChatApi(computerBase(client, key));
    if (apis.size >= MAX_APIS) apis.delete(apis.keys().next().value!);
    apis.set(key, api);
  }
  return api;
}

function setRecord(slot: string, record: CanonicalChatRecord) {
  const state = useChatStore.getState();
  const previous = state.records[record.chat.id]?.record;
  if (previous && previous.chat.revision > record.chat.revision) return;
  useChatStore.setState({ records: { ...state.records, [record.chat.id]: { slot, record } } });
}

export function setDetail(slot: string, detail: ChatDetail) {
  const state = useChatStore.getState();
  const details = { ...state.details };
  delete details[detail.record.chat.id];
  details[detail.record.chat.id] = { slot, detail };
  const ids = Object.keys(details);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_DETAILS))) delete details[id];
  const { [detail.record.chat.id]: _cleared, ...detailErrors } = state.detailErrors;
  useChatStore.setState({ details, detailErrors });
  setRecord(slot, detail.record);
}

export function updateDetail(chatId: string, change: (detail: ChatDetail) => ChatDetail) {
  const entry = useChatStore.getState().details[chatId];
  if (entry) setDetail(entry.slot, change(entry.detail));
}

export { applyAdmission };

export async function loadDetail(client: MatrixClient, slot: string, chatId: string) {
  try {
    setDetail(slot, await chatApi(client, slot).detail(chatId));
  } catch (error: unknown) {
    console.warn("[chat] detail load failed", error instanceof Error ? error.name : "UnknownError");
    // A restored tab whose chat is gone says so, instead of blaming the connection.
    const message = error instanceof ChatRequestError && error.status === 404 ? "This chat isn't on this computer anymore." : chatErrorMessage(error);
    useChatStore.setState({ detailErrors: { ...useChatStore.getState().detailErrors, [chatId]: message } });
  }
}

export async function loadList(client: MatrixClient, slot = "primary") {
  try {
    const page = await chatApi(client, slot).list();
    const records = { ...useChatStore.getState().records };
    for (const id of Object.keys(records)) if (records[id]!.slot === slot) delete records[id];
    for (const record of page.items) records[record.chat.id] = { slot, record };
    useChatStore.setState({ records, listLoaded: { ...useChatStore.getState().listLoaded, [slot]: true }, listError: null });
  } catch (error: unknown) {
    console.warn("[chat] list load failed", error instanceof Error ? error.name : "UnknownError");
    useChatStore.setState({ listLoaded: { ...useChatStore.getState().listLoaded, [slot]: true }, listError: chatErrorMessage(error) });
  }
}

export async function loadCatalog(client: MatrixClient, slot: string) {
  const current = useChatStore.getState().catalogs[slot];
  if (current?.loading) return;
  const keyless = current?.keyless ?? NO_KEYLESS;
  useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog: current?.catalog ?? null, error: null, loading: true, keyless } } });
  try {
    const loaded = await chatApi(client, slot).catalog();
    useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog: loaded.catalog, error: null, loading: false, keyless: new Set(loaded.keyless) } } });
  } catch (error: unknown) {
    console.warn("[chat] provider catalog failed", error instanceof Error ? error.name : "UnknownError");
    useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog: current?.catalog ?? null, error: "Models are unavailable right now.", loading: false, keyless } } });
  }
}

export function useCatalog(slot: string): CatalogEntry {
  const client = useClient();
  const entry = useChatStore((state) => state.catalogs[slot]);
  useEffect(() => {
    if (!useChatStore.getState().catalogs[slot]) void loadCatalog(client, slot);
  }, [client, slot]);
  return entry ?? EMPTY_CATALOG;
}
const EMPTY_CATALOG: CatalogEntry = { catalog: null, error: null, loading: true, keyless: NO_KEYLESS };

// ---- event stream: one per computer, shared by everything that shows chats ----------------

const streams = new Map<string, { users: number; close(): void }>();
const refetchTimers = new Map<string, ReturnType<typeof setTimeout>>();
const listTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleDetail(client: MatrixClient, slot: string, chatId: string) {
  if (!useChatStore.getState().details[chatId]) return;
  clearTimeout(refetchTimers.get(chatId));
  refetchTimers.set(chatId, setTimeout(() => {
    refetchTimers.delete(chatId);
    void loadDetail(client, slot, chatId);
  }, 150));
}

function scheduleList(client: MatrixClient, slot: string) {
  clearTimeout(listTimers.get(slot));
  listTimers.set(slot, setTimeout(() => {
    listTimers.delete(slot);
    void loadList(client, slot);
  }, 800));
}

export function handleFrame(client: MatrixClient, slot: string, frame: CanonicalChatTransportFrame) {
  if (frame.type === "chat.content") {
    const { chatId } = frame.event;
    if (useChatStore.getState().details[chatId]) updateDetail(chatId, (detail) => applyContent(detail, frame.content));
    else setRecord(slot, frame.content.record);
    if (frame.event.eventType === "run.completed" || frame.event.eventType === "run.failed" || frame.event.eventType === "run.aborted") {
      scheduleDetail(client, slot, chatId);
    }
    return;
  }
  if (frame.type === "chat.event") {
    const { chatId, eventType } = frame.event;
    if (eventType === "chat.deleted") {
      const { [chatId]: _gone, ...records } = useChatStore.getState().records;
      useChatStore.setState({ records });
      return;
    }
    scheduleDetail(client, slot, chatId);
    scheduleList(client, slot);
  }
}

/** Keeps the computer's chat event stream open while any caller is mounted. */
export function useChatEvents(slot: string) {
  const client = useClient();
  useEffect(() => {
    let entry = streams.get(slot);
    if (!entry) {
      const close = chatApi(client, slot).events({
        onFrame: (frame) => handleFrame(client, slot, frame),
        onGap: () => {
          void loadList(client, slot);
          for (const [chatId, detail] of Object.entries(useChatStore.getState().details)) if (detail.slot === slot) void loadDetail(client, slot, chatId);
        },
      });
      entry = { users: 0, close };
      streams.set(slot, entry);
    }
    entry.users += 1;
    return () => {
      const current = streams.get(slot);
      if (!current) return;
      current.users -= 1;
      if (current.users <= 0) {
        current.close();
        streams.delete(slot);
      }
    };
  }, [client, slot]);
}
