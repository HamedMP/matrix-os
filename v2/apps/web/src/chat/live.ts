import { applyFrames, emptyChat, hostChats, type ChatState } from "@mos/client/chat";
import type { SessionId, StreamItem } from "@mos/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { syncSession } from "./tabs";

export const chats = hostChats();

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
