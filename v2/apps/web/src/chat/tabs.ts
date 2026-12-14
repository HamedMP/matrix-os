import { ChatSession, ComputerId, ProjectId, SessionId, SpaceId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const ChatTab = z.object({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/),
  sessionId: SessionId.nullable(),
  title: z.string().min(1).max(120),
  harness: ChatSession.shape.harness.nullable(),
  computerId: ComputerId,
  projectId: ProjectId.nullable(),
  spaceId: SpaceId.nullable(),
  status: ChatSession.shape.status,
  updatedAt: z.iso.datetime(),
  open: z.boolean(),
});
export type ChatTab = z.infer<typeof ChatTab>;

const storageKey = "mos.chats";
const maxTabs = 200;
const listeners = new Set<() => void>();

const read = (): readonly ChatTab[] => {
  try {
    const parsed = z
      .array(ChatTab)
      .max(maxTabs)
      .safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
};

let tabs = read();
const draftKey = "mos.chat-drafts";
const readDrafts = () => {
  try {
    const parsed = z
      .record(z.string(), z.string().max(128_000))
      .safeParse(JSON.parse(window.localStorage.getItem(draftKey) ?? "{}"));
    return new Map(parsed.success ? Object.entries(parsed.data) : []);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return new Map<string, string>();
  }
};
const drafts = readDrafts();
let draftTimer: number | undefined;

const persist = () => {
  window.localStorage.setItem(storageKey, JSON.stringify(tabs));
};

const publish = (next: readonly ChatTab[], save = true) => {
  tabs = next.length > maxTabs ? dropOldest(next) : next;
  if (save) persist();
  for (const listener of listeners) listener();
};

const dropOldest = (list: readonly ChatTab[]) => {
  const closed = list.filter((tab) => !tab.open).toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const drop = new Set(closed.slice(0, list.length - maxTabs).map((tab) => tab.id));
  return list.filter((tab) => !drop.has(tab.id));
};

const patch = (id: string, change: (tab: ChatTab) => ChatTab, save = true) => {
  if (!tabs.some((tab) => tab.id === id)) return;
  publish(
    tabs.map((tab) => (tab.id === id ? change(tab) : tab)),
    save,
  );
};

export const newChatTab = (place: {
  readonly computerId: ComputerId;
  readonly projectId: ProjectId | null;
  readonly spaceId: SpaceId | null;
}) => {
  const tab: ChatTab = {
    id: crypto.randomUUID(),
    sessionId: null,
    title: "New chat",
    harness: null,
    status: "idle",
    updatedAt: new Date().toISOString(),
    open: true,
    ...place,
  };
  publish([...tabs, tab]);
  return tab;
};

const saveDrafts = () => {
  for (const id of drafts.keys()) if (!tabs.some((tab) => tab.id === id)) drafts.delete(id);
  window.localStorage.setItem(draftKey, JSON.stringify(Object.fromEntries(drafts)));
};

export const draftOf = (id: string) => drafts.get(id) ?? "";

export const setDraft = (id: string, draft: string) => {
  if (draft) drafts.set(id, draft);
  else drafts.delete(id);
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(saveDrafts, 400);
};

export const setDraftPlace = (id: string, place: Partial<Pick<ChatTab, "computerId" | "projectId" | "spaceId">>) =>
  patch(id, (tab) => (tab.sessionId ? tab : { ...tab, ...place }));

export const startedChat = (id: string, sessionId: SessionId, title: string, harness: ChatTab["harness"]) =>
  patch(id, (tab) => ({ ...tab, sessionId, title, harness, status: "working" }));

export const syncSession = (session: ChatSession) => {
  const tab = tabs.find((candidate) => candidate.sessionId === session.id);
  if (!tab) return;
  if (tab.title === session.title && tab.status === session.status && tab.updatedAt === session.updatedAt) return;
  patch(tab.id, (current) => ({
    ...current,
    title: session.title,
    status: session.status,
    harness: session.harness,
    updatedAt: session.updatedAt,
  }));
};

export const closeChatTab = (id: string) => {
  const tab = tabs.find((candidate) => candidate.id === id);
  if (!tab) return;
  if (!tab.sessionId) publish(tabs.filter((candidate) => candidate.id !== id));
  else patch(id, (current) => ({ ...current, open: false }));
};

export const reopenChatTab = (id: string) => patch(id, (tab) => ({ ...tab, open: true }));

export const chatTabs = () => tabs;

export const chatTab = (id: string) => tabs.find((tab) => tab.id === id);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const subscribeChatTabs = subscribe;

export const useChatTabs = () => useSyncExternalStore(subscribe, () => tabs);

export const useChatTab = (id: string) => useSyncExternalStore(subscribe, () => chatTab(id));
