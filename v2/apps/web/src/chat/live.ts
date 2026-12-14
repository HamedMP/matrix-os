import { hostComputers } from "@mos/client";
import {
  applyFrames,
  ChatError,
  draftImages,
  emptyChat,
  hostChats,
  type ChatsPort,
  type ChatState,
} from "@mos/client/chat";
import {
  AccountId,
  type ChatSession,
  ComputerId,
  type SessionId,
  type StreamItem,
  type HarnessStatus,
} from "@mos/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { panelOf } from "./panel/state";
import { chatTabs, syncSession, tabOfSession } from "./tabs";

const here = ComputerId.parse("cmp_this");
const images = draftImages(hostChats);
const owner = (sessionId: SessionId) => {
  const main = tabOfSession(sessionId);
  const tab =
    main ?? chatTabs().find((candidate) => panelOf(candidate.id).tabs.some((side) => side.sessionId === sessionId));
  if (!tab) throw new ChatError("unavailable", "That chat is no longer open.");
  return tab.computerId;
};
let focused: ComputerId | null = null;
let latestProbe: Promise<readonly HarnessStatus[]> | undefined;
export const focusChat = (id: ComputerId) => {
  focused = id;
  return () => {
    if (focused === id) focused = null;
  };
};
const target = () => {
  if (!focused) throw new ChatError("unavailable", "Select a computer first.");
  return focused;
};
const probe = async (): Promise<readonly HarnessStatus[]> => {
  const request = hostChats(target()).harnesses();
  latestProbe = request;
  try {
    const result = await request;
    return latestProbe === request ? result : latestProbe;
  } catch (error) {
    if (request !== latestProbe) return latestProbe;
    throw error;
  }
};

let listing: Promise<readonly ChatSession[]> | undefined;
const listAcrossComputers = async (computerId: ComputerId) => {
  const computers = hostComputers().snapshot();
  const ids = [
    computerId,
    ...computers.computers.filter((c) => computers.tunnels[c.id]?.state === "online").map((c) => c.id),
  ];
  const results = await Promise.allSettled(ids.map((id) => hostChats(id).listSessions()));
  const available = new Set(ids.filter((_, index) => results[index]?.status === "fulfilled"));
  const sessions = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  // A partial refresh must not prune archived tabs belonging to an offline computer.
  for (const tab of chatTabs()) {
    const harness = tab.driver ?? tab.harness;
    if (!tab.sessionId || !harness || tab.open || available.has(tab.computerId)) continue;
    sessions.push({
      id: tab.sessionId,
      kind: "chat",
      computerId: tab.computerId,
      projectId: tab.projectId,
      title: tab.title,
      harness,
      accountId: AccountId.parse("acc_local"),
      branch: null,
      status: tab.status,
      updatedAt: tab.updatedAt,
      cwd: null,
      parentId: null,
    });
  }
  return sessions;
};

export const chats: ChatsPort = {
  get availability() {
    return hostChats(here).availability;
  },
  harnesses: probe,
  listSessions: async (computerId) => {
    const request = listAcrossComputers(computerId);
    listing = request;
    const result = await request;
    return request === listing ? result : listing;
  },
  startChat: async (input) => {
    if (input.forkFrom && owner(input.forkFrom) !== input.computerId)
      throw new ChatError("rejected", "The parent chat is on another computer.");
    return images.send(input.computerId, input.attachments, (attachments) =>
      hostChats(input.computerId).startChat({ ...input, attachments }),
    );
  },
  sendMessage: async (input) => {
    const id = owner(input.sessionId);
    return images.send(id, input.attachments, (attachments) => hostChats(id).sendMessage({ ...input, attachments }));
  },
  stopTurn: async (input) => hostChats(owner(input.sessionId)).stopTurn(input),
  retryTurn: async (input) => hostChats(owner(input.sessionId)).retryTurn(input),
  answerRequest: async (input) => hostChats(owner(input.sessionId)).answerRequest(input),
  subscribe: (sessionId, subscription) => hostChats(owner(sessionId)).subscribe(sessionId, subscription),
  uploadAttachment: images.stage,
  readAttachment: async (id) => {
    for (const entry of live.values()) {
      const session = entry.state.session;
      if (
        session &&
        entry.state.items.some(
          (item) => item.type === "user_message" && item.attachments.some((image) => image.id === id),
        )
      )
        return hostChats(session.computerId).readAttachment(id);
    }
    throw new ChatError("unavailable", "Open the chat to view its images.");
  },
  commands: async (input) => hostChats(target()).commands(input),
  searchFiles: async (cwd, query) => hostChats(target()).searchFiles(cwd, query),
  readDiff: async (cwd) => hostChats(target()).readDiff(cwd),
};

type Live = {
  state: ChatState;
  queue: StreamItem[];
  flush: number | null;
  stop: () => void;
  readonly listeners: Set<() => void>;
};

const live = new Map<SessionId, Live>();
const maxLive = 48;

const schedule = (callback: () => void) =>
  document.visibilityState === "visible" ? window.requestAnimationFrame(callback) : window.setTimeout(callback, 100);

const flush = (sessionId: SessionId) => {
  const entry = live.get(sessionId);
  if (!entry) return;
  entry.flush = null;
  const frames = entry.queue;
  entry.queue = [];
  const before = entry.state;
  entry.state = applyFrames(entry.state, frames);
  if (entry.state.session && entry.state.session !== before.session) syncSession(entry.state.session);
  if (entry.state.needsSnapshot) {
    entry.stop();
    entry.state = { ...emptyChat, items: entry.state.items, turns: entry.state.turns, session: entry.state.session };
    entry.stop = open(sessionId, entry);
  }
  if (entry.state !== before) for (const listener of entry.listeners) listener();
};

const open = (sessionId: SessionId, entry: Live) =>
  chats.subscribe(sessionId, {
    afterSeq: () => entry.state.seq,
    onItem: (item) => {
      entry.queue.push(item);
      entry.flush ??= schedule(() => flush(sessionId));
    },
  });

export const watchChat = (sessionId: SessionId) => {
  const existing = live.get(sessionId);
  if (existing) return existing;
  if (live.size >= maxLive) {
    const idle = [...live].find(([, entry]) => entry.listeners.size === 0);
    if (idle) {
      idle[1].stop();
      live.delete(idle[0]);
    }
  }
  const entry: Live = { state: emptyChat, queue: [], flush: null, stop: () => undefined, listeners: new Set() };
  live.set(sessionId, entry);
  entry.stop = open(sessionId, entry);
  return entry;
};

export const forgetChat = (sessionId: SessionId) => {
  const entry = live.get(sessionId);
  if (!entry) return;
  entry.stop();
  live.delete(sessionId);
};

export const chatState = (sessionId: SessionId) => live.get(sessionId)?.state ?? emptyChat;

export const useChatState = (sessionId: SessionId | null): ChatState => {
  useEffect(() => {
    if (sessionId) watchChat(sessionId);
  }, [sessionId]);
  return useSyncExternalStore(
    (listener) => {
      if (!sessionId) return () => undefined;
      const entry = watchChat(sessionId);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    () => (sessionId ? chatState(sessionId) : emptyChat),
  );
};
