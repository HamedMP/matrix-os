"use client";

import { useSyncExternalStore } from "react";
import { INITIAL_TALK_STATE, reduceTalk, type TalkEvent, type TalkState } from "./talk-model.js";
import { createListenerSet } from "../matrix-agent/listeners.js";

/** One talk store per renderer: the orb, the talk bar and the rabbit read it. */
export function createTalkStore(initial: TalkState = INITIAL_TALK_STATE) {
  let state = initial;
  const listeners = createListenerSet();
  return {
    getState: () => state,
    dispatch(event: TalkEvent): void {
      const next = reduceTalk(state, event);
      if (next === state) return;
      state = next;
      listeners.notify();
    },
    subscribe: (listener: () => void): (() => void) => listeners.add(listener),
  };
}
export type TalkStore = ReturnType<typeof createTalkStore>;

export const talkStore: TalkStore = createTalkStore();

export function useTalk<T>(selector: (state: TalkState) => T, store: TalkStore = talkStore): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()), () => selector(store.getState()));
}
