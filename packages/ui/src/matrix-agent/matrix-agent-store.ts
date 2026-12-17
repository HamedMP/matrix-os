"use client";

import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { AgentInboxModel } from "../agent-inbox-model.js";
import { deriveRabbitAttention, IDLE_RABBIT_ATTENTION, sameAttention, type RabbitAttention } from "./rabbit-attention.js";
import { normalizeAgentContext, type AgentContextRef } from "./context.js";
import { createListenerSet } from "./listeners.js";

/** `matrixAgent.state` for the WS-3 titlebar (interfaces.md, WS-14 A1). */
export type MatrixAgentState = "idle" | "working" | "needs-you" | "open";
export type MatrixAgentSurface = "overlay" | "panel";

export interface MatrixAgentSnapshot {
  inbox: AgentInboxModel | null;
  attention: RabbitAttention;
  open: boolean;
  /** Overlay (Desktop, Canvas, Studio) or the docked Studio side panel: one agent, two hosts. */
  surface: MatrixAgentSurface;
  /** The one draft shared by the overlay and the side panel. */
  draft: string;
  /** Context the next message carries; a removed chip is gone for that message only. */
  context: AgentContextRef[];
  /** Ids (kind:id) the owner removed for the next message. */
  dismissedContext: string[];
  /** Bumped on every open so hosts can move focus into the composer. */
  openGeneration: number;
  /** A turn is being sent; survives closing and switching surfaces, so it cannot be sent twice. */
  sending: boolean;
  /** The attention peek: which item it shows and until when; survives remounts. */
  peek: { key: string; until: number } | null;
  /** Items whose peek was dismissed or timed out; never peek twice (newest 32). */
  peekedKeys: string[];
}

export interface OpenMatrixAgentOptions {
  context?: readonly AgentContextRef[];
  prefill?: string;
  surface?: MatrixAgentSurface;
}

export const MAX_AGENT_DRAFT_CHARS = 32_000;

export interface MatrixAgentStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): MatrixAgentSnapshot;
  getState(): MatrixAgentState;
  setInbox(model: AgentInboxModel | null): void;
  /** Re-derives attention against the clock, so a need ages out without a new summary. */
  refreshAttention(): void;
  open(options?: OpenMatrixAgentOptions): void;
  close(): void;
  toggle(): void;
  setSurface(surface: MatrixAgentSurface): void;
  setDraft(draft: string): void;
  setContext(context: readonly AgentContextRef[]): void;
  dismissContext(key: string): void;
  /** After a send: the draft clears and dismissed chips come back for the next message. */
  consumeTurn(): void;
  /** After a send while the owner kept typing: chips come back, the new draft stays. */
  restoreContext(): void;
  setSending(sending: boolean): void;
  /** Starts the peek for a new item (once per item). */
  beginPeek(key: string, until: number): void;
  /** Ends the peek; the item never peeks again. */
  endPeek(key: string): void;
  /** Clears everything owner-specific (sign-out, computer switch). */
  reset(): void;
}

export function createMatrixAgentStore({ now = Date.now }: { now?: () => number } = {}): MatrixAgentStore {
  const listeners = createListenerSet();
  let snapshot: MatrixAgentSnapshot = {
    inbox: null, attention: IDLE_RABBIT_ATTENTION, open: false, surface: "overlay", draft: "", context: [], dismissedContext: [], openGeneration: 0, sending: false,
    peek: null, peekedKeys: [],
  };
  const emit = (next: MatrixAgentSnapshot) => {
    if (next === snapshot) return;
    snapshot = next;
    listeners.notify();
  };
  const withAttention = (inbox: AgentInboxModel | null): RabbitAttention => {
    const attention = deriveRabbitAttention(inbox, now());
    // Keep the old object when nothing visible changed, so selectors stay referentially stable.
    return sameAttention(attention, snapshot.attention) ? snapshot.attention : attention;
  };
  const store: MatrixAgentStore = {
    subscribe: (listener) => listeners.add(listener),
    getSnapshot: () => snapshot,
    getState() {
      if (snapshot.open) return "open";
      return snapshot.attention.state === "needs" ? "needs-you" : snapshot.attention.state;
    },
    setInbox(inbox) {
      const attention = withAttention(inbox);
      emit({ ...snapshot, inbox, attention });
    },
    refreshAttention() {
      const attention = withAttention(snapshot.inbox);
      if (attention !== snapshot.attention) emit({ ...snapshot, attention });
    },
    open(options = {}) {
      const prefill = options.prefill?.slice(0, MAX_AGENT_DRAFT_CHARS);
      emit({
        ...snapshot,
        open: true,
        surface: options.surface ?? snapshot.surface,
        // A prefill never silently replaces words the owner already typed.
        draft: prefill === undefined ? snapshot.draft : snapshot.draft.trim() ? `${snapshot.draft}\n\n${prefill}`.slice(0, MAX_AGENT_DRAFT_CHARS) : prefill,
        context: options.context ? normalizeAgentContext(options.context) : snapshot.context,
        dismissedContext: options.context ? [] : snapshot.dismissedContext,
        openGeneration: snapshot.openGeneration + 1,
      });
    },
    close() { if (snapshot.open) emit({ ...snapshot, open: false }); },
    toggle() { if (snapshot.open) store.close(); else store.open(); },
    setSurface(surface) { if (surface !== snapshot.surface) emit({ ...snapshot, surface }); },
    setDraft(draft) { const next = draft.slice(0, MAX_AGENT_DRAFT_CHARS); if (next !== snapshot.draft) emit({ ...snapshot, draft: next }); },
    setContext(context) {
      const next = normalizeAgentContext(context);
      const same = next.length === snapshot.context.length && next.every((ref, index) => {
        const current = snapshot.context[index];
        return current?.kind === ref.kind && current.id === ref.id && current.label === ref.label;
      });
      if (!same) emit({ ...snapshot, context: next, dismissedContext: snapshot.dismissedContext.filter((key) => next.some((ref) => `${ref.kind}:${ref.id}` === key)) });
    },
    dismissContext(key) {
      if (snapshot.dismissedContext.includes(key)) return;
      emit({ ...snapshot, dismissedContext: [...snapshot.dismissedContext, key] });
    },
    consumeTurn() { emit({ ...snapshot, draft: "", dismissedContext: [] }); },
    restoreContext() { if (snapshot.dismissedContext.length > 0) emit({ ...snapshot, dismissedContext: [] }); },
    setSending(sending) { if (snapshot.sending !== sending) emit({ ...snapshot, sending }); },
    beginPeek(key, until) {
      if (snapshot.peekedKeys.includes(key) || snapshot.peek?.key === key) return;
      emit({ ...snapshot, peek: { key, until } });
    },
    endPeek(key) {
      if (snapshot.peek?.key !== key && snapshot.peekedKeys.includes(key)) return;
      emit({ ...snapshot, peek: snapshot.peek?.key === key ? null : snapshot.peek, peekedKeys: [...snapshot.peekedKeys.filter((entry) => entry !== key), key].slice(-32) });
    },
    reset() {
      emit({ inbox: null, attention: IDLE_RABBIT_ATTENTION, open: false, surface: "overlay", draft: "", context: [], dismissedContext: [], openGeneration: snapshot.openGeneration + 1, sending: false, peek: null, peekedKeys: [] });
    },
  };
  return store;
}

/** The process-wide agent: the top bar, the minimized rabbit and the overlay all read it. */
export const matrixAgentStore: MatrixAgentStore = createMatrixAgentStore();

const StoreContext = createContext<MatrixAgentStore>(matrixAgentStore);

export function MatrixAgentStoreProvider({ store, children }: { store: MatrixAgentStore; children: ReactNode }) {
  return createElement(StoreContext.Provider, { value: store }, children);
}

export function useMatrixAgentStore(): MatrixAgentStore {
  return useContext(StoreContext);
}

/** Select a stable slice: return primitives or objects the store already holds. */
export function useMatrixAgent<T>(selector: (snapshot: MatrixAgentSnapshot) => T): T {
  const store = useMatrixAgentStore();
  return useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()), () => selector(store.getSnapshot()));
}

/** OV-7: the one way other workstreams open the agent (replaces `overlay.open` and `overlay.askAbout`). */
export function openMatrixAgent(options: OpenMatrixAgentOptions = {}): void {
  matrixAgentStore.open(options);
}

/** `matrixAgent.state` for consumers outside React. */
export const matrixAgent = {
  get state(): MatrixAgentState { return matrixAgentStore.getState(); },
  subscribe(listener: (state: MatrixAgentState) => void): () => void {
    let last = matrixAgentStore.getState();
    return matrixAgentStore.subscribe(() => {
      const next = matrixAgentStore.getState();
      if (next !== last) { last = next; listener(next); }
    });
  },
};
