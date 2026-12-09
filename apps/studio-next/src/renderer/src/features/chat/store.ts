import type { MatrixClient } from "@matrix-os/client";
import type { CanonicalChatRecord, CanonicalChatTransportFrame, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { useEffect } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { chatErrorMessage, computerBase, createChatApi, type ChatApi } from "./api";
import { applyAdmission, applyContent } from "./merge";
import type { ChatDetail } from "./transcript";

/**
 * Chat state shared by every chat tab, the sidebar rows and the history panel. Records come
 * from the chat list and from stream frames; details are loaded per open chat. Bounded.
 */
const MAX_DETAILS = 24;
const MAX_APIS = 16;

interface DetailEntry { slot: string; detail: ChatDetail }
interface CatalogEntry { catalog: CanonicalProviderCatalog | null; error: string | null; loading: boolean }

interface ChatState {
  records: Record<string, { slot: string; record: CanonicalChatRecord }>;
  listLoaded: boolean;
  listError: string | null;
  details: Record<string, DetailEntry>;
  detailErrors: Record<string, string>;
  catalogs: Record<string, CatalogEntry>;
}

export const useChatStore = create<ChatState>(() => ({
  records: {}, listLoaded: false, listError: null, details: {}, detailErrors: {}, catalogs: {},
}));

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
    useChatStore.setState({ detailErrors: { ...useChatStore.getState().detailErrors, [chatId]: chatErrorMessage(error) } });
  }
}

export async function loadList(client: MatrixClient, slot = "primary") {
  try {
    const page = await chatApi(client, slot).list();
    const records = { ...useChatStore.getState().records };
    for (const id of Object.keys(records)) if (records[id]!.slot === slot) delete records[id];
    for (const record of page.items) records[record.chat.id] = { slot, record };
    useChatStore.setState({ records, listLoaded: true, listError: null });
  } catch (error: unknown) {
    console.warn("[chat] list load failed", error instanceof Error ? error.name : "UnknownError");
    useChatStore.setState({ listLoaded: true, listError: chatErrorMessage(error) });
  }
}

export async function loadCatalog(client: MatrixClient, slot: string) {
  const current = useChatStore.getState().catalogs[slot];
  if (current?.loading) return;
  useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog: current?.catalog ?? null, error: null, loading: true } } });
  try {
    const catalog = await chatApi(client, slot).catalog();
    useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog, error: null, loading: false } } });
  } catch (error: unknown) {
    console.warn("[chat] provider catalog failed", error instanceof Error ? error.name : "UnknownError");
    useChatStore.setState({ catalogs: { ...useChatStore.getState().catalogs, [slot]: { catalog: current?.catalog ?? null, error: "Models are unavailable right now.", loading: false } } });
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
const EMPTY_CATALOG: CatalogEntry = { catalog: null, error: null, loading: true };

// ---- event stream: one per computer, shared by everything that shows chats ----------------

const streams = new Map<string, { users: number; close(): void }>();
const refetchTimers = new Map<string, ReturnType<typeof setTimeout>>();
let listTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleDetail(client: MatrixClient, slot: string, chatId: string) {
  if (!useChatStore.getState().details[chatId]) return;
  clearTimeout(refetchTimers.get(chatId));
  refetchTimers.set(chatId, setTimeout(() => {
    refetchTimers.delete(chatId);
    void loadDetail(client, slot, chatId);
  }, 150));
}

function scheduleList(client: MatrixClient, slot: string) {
  clearTimeout(listTimer);
  listTimer = setTimeout(() => void loadList(client, slot), 800);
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
