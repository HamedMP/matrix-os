import { isHarness } from "@mos/ui/components/harness-icon";
import { ChatSession, FolderPath, ComputerId, ProjectId, SessionId, SpaceId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const ChatTab = z.object({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/),
  sessionId: SessionId.nullable(),
  title: z.string().min(1).max(120),
  harness: ChatSession.shape.harness.transform((h) => (isHarness(h) ? h : null)).nullable(),
  driver: ChatSession.shape.harness.optional(),
  computerId: ComputerId,
  projectId: ProjectId.nullable(),
  spaceId: SpaceId.nullable(),
  status: ChatSession.shape.status,
  updatedAt: z.iso.datetime(),
  open: z.boolean(),
  checkout: z
    .object({ path: FolderPath, branch: z.string().max(255).nullable() })
    .nullable()
    .optional(),
  pinned: z.boolean().optional(),
  renamed: z.boolean().optional(),
  unread: z.boolean().optional(),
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
  const empty = tabs.find(
    (tab) =>
      tab.open &&
      !tab.sessionId &&
      !tab.renamed &&
      !tab.checkout &&
      !draftOf(tab.id) &&
      tab.computerId === place.computerId &&
      tab.projectId === place.projectId &&
      tab.spaceId === place.spaceId,
  );
  if (empty) return empty;
  if (tabs.filter((tab) => tab.open).length >= maxTabs) return null;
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

const draftListeners = new Set<() => void>();
const maxDrafts = 300;

const saveDrafts = () => {
  const kept = [...drafts].filter(([id]) => tabs.some((tab) => tab.id === id));
  window.localStorage.setItem(draftKey, JSON.stringify(Object.fromEntries(kept)));
};

export const draftOf = (id: string) => drafts.get(id) ?? "";

export const setDraft = (id: string, draft: string) => {
  drafts.delete(id);
  if (draft) drafts.set(id, draft);
  for (const old of drafts.keys()) {
    if (drafts.size <= maxDrafts) break;
    drafts.delete(old);
  }
  for (const listener of draftListeners) listener();
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(saveDrafts, 400);
};

export const appendToDraft = (id: string, text: string) => {
  const current = draftOf(id).trimEnd();
  setDraft(id, current ? `${current}\n\n${text}` : text);
};

const subscribeDrafts = (listener: () => void) => {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
};

export const useDraft = (id: string) => useSyncExternalStore(subscribeDrafts, () => draftOf(id));

export const setDraftPlace = (id: string, place: Partial<Pick<ChatTab, "computerId" | "projectId" | "spaceId">>) =>
  patch(id, (tab) => (tab.sessionId ? tab : { ...tab, checkout: null, ...place }));

export const setCheckout = (id: string, checkout: ChatTab["checkout"]) =>
  patch(id, (tab) => (tab.sessionId ? tab : { ...tab, checkout }));

export const startedChat = (id: string, sessionId: SessionId, title: string, harness: ChatSession["harness"]) =>
  patch(id, (tab) => ({
    ...tab,
    sessionId,
    title: tab.renamed ? tab.title : title,
    driver: harness,
    harness: isHarness(harness) ? harness : null,
    status: "working",
  }));

export const renameChat = (id: string, value: string) => {
  const title = value.trim().slice(0, 120);
  if (title) patch(id, (tab) => ({ ...tab, title, renamed: true }));
};

export const togglePin = (id: string) => patch(id, (tab) => ({ ...tab, pinned: !tab.pinned }));
export const toggleUnread = (id: string) => patch(id, (tab) => ({ ...tab, unread: !tab.unread }));
export const swapChats = (a: string, b: string) => {
  const left = chatTab(a),
    right = chatTab(b);
  if (!left || !right) return;
  publish(tabs.map((tab) => (tab === left ? right : tab === right ? left : tab)));
};

export const markRead = (id: string) => {
  if (chatTab(id)?.unread) patch(id, (tab) => ({ ...tab, unread: false }));
};

const fromSession = (tab: ChatTab, session: ChatSession): ChatTab => {
  const title = tab.renamed ? tab.title : session.title;
  const { status, updatedAt, harness } = session;
  if (
    tab.title === title &&
    tab.status === status &&
    tab.updatedAt === updatedAt &&
    (tab.driver ?? tab.harness) === harness
  )
    return tab;
  const unread =
    tab.unread || (status !== "working" && status !== "idle" && (updatedAt !== tab.updatedAt || status !== tab.status));
  return { ...tab, title, status, updatedAt, driver: harness, harness: isHarness(harness) ? harness : null, unread };
};

export const syncSession = (session: ChatSession) => {
  const tab = tabOfSession(session.id);
  if (!tab) return;
  const next = fromSession(tab, session);
  if (tab !== next) patch(tab.id, () => next);
};

export const adoptSessions = (sessions: readonly ChatSession[]) => {
  const main = new Map(sessions.filter((session) => !session.parentId).map((session) => [session.id, session]));
  const kept = tabs.map((tab) => {
    const session = tab.sessionId && main.get(tab.sessionId);
    return session ? fromSession(tab, session) : tab;
  });
  const known = new Set(kept.flatMap((tab) => (tab.sessionId ? [tab.sessionId] : [])));
  const added = [...main.values()]
    .filter((session) => !known.has(session.id))
    .slice(0, maxTabs)
    .map((session): ChatTab => ({
      id: crypto.randomUUID(),
      sessionId: session.id,
      title: session.title,
      driver: session.harness,
      harness: isHarness(session.harness) ? session.harness : null,
      computerId: session.computerId,
      projectId: session.projectId,
      spaceId: null,
      status: session.status,
      updatedAt: session.updatedAt,
      open: false,
    }));
  const unchanged =
    added.length === 0 && kept.length === tabs.length && kept.every((tab, index) => tab === tabs[index]);
  if (!unchanged) publish([...kept, ...added]);
};

export const tabOfSession = (sessionId: SessionId) => tabs.find((tab) => tab.sessionId === sessionId);

export const closeChatTab = (id: string) => {
  const tab = tabs.find((candidate) => candidate.id === id);
  if (!tab) return;
  if (!tab.sessionId && !draftOf(id) && !tab.renamed) publish(tabs.filter((candidate) => candidate.id !== id));
  else patch(id, (current) => ({ ...current, open: false }));
};

export const unlinkSavedChat = (id: string, spaceId: string) => {
  const tab = tabs.find((candidate) => candidate.sessionId === id);
  if (!tab || tab.open || tab.spaceId !== spaceId) return false;
  patch(tab.id, (current) => ({ ...current, spaceId: null }));
  return true;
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
