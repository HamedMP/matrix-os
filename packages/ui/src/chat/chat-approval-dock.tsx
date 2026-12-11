import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ReadChatApprovalDiff } from "@matrix-os/client";
import { isMacPlatform } from "../studio/primitives/primitive-model.js";

/**
 * Studio's docked approval (Figma 4.2 `3064:23226`): the oldest waiting tool approval of a Chat renders directly above
 * its composer, a marker keeps its place in the transcript, and ⌘↵ (Ctrl+↵) approves it from the composer.
 * One store per Chat column; the hosts mount `ChatApprovalDockProvider` around the transcript and the composer area,
 * and `ChatApprovalDock` just above the composer. Without the provider (classic Chat) nothing docks.
 */

/** What a waiting card did with the approve shortcut. */
export type ApprovalShortcutOutcome = "approved" | "busy" | "unavailable";

interface DockEntry {
  key: string;
  /** The card's inline slot: document order of the slots is the transcript's age order. */
  slot: HTMLElement;
  approve(): ApprovalShortcutOutcome;
  /** Remember the reader's place just before this slot swaps between card and marker. */
  capture(): void;
}

export interface ChatApprovalDockSnapshot {
  dockedKey: string | null;
  dock: HTMLElement | null;
  /** The card that should hold focus; `seq` repeats a request for a card that already had one. */
  focus: { key: string; seq: number } | null;
}

/** Waiting approvals mounted in one Chat; beyond this they stay inline and off the shortcut. */
const MAX_ENTRIES = 64;
const EMPTY: ChatApprovalDockSnapshot = { dockedKey: null, dock: null, focus: null };

export function createChatApprovalDockStore() {
  const entries = new Map<string, DockEntry>();
  const listeners = new Set<() => void>();
  let dock: HTMLElement | null = null;
  let snapshot = EMPTY;
  let seq = 0;
  const ordered = () => [...entries.values()].sort((a, b) => (
    a.slot.compareDocumentPosition(b.slot) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  ));
  const publish = (focus: ChatApprovalDockSnapshot["focus"]) => {
    const dockedKey = dock ? ordered()[0]?.key ?? null : null;
    if (dockedKey === snapshot.dockedKey && dock === snapshot.dock && focus === snapshot.focus) return;
    if (dockedKey !== snapshot.dockedKey) {
      for (const key of [snapshot.dockedKey, dockedKey]) if (key) entries.get(key)?.capture();
    }
    snapshot = { dockedKey, dock, focus };
    for (const listener of listeners) listener();
  };
  const requestFocus = (key: string | null) => publish(key ? { key, seq: ++seq } : null);
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    register(entry: DockEntry): () => void {
      if (!entries.has(entry.key) && entries.size >= MAX_ENTRIES) return () => undefined;
      entries.set(entry.key, entry);
      publish(snapshot.focus);
      return () => {
        if (entries.get(entry.key) !== entry) return;
        entries.delete(entry.key);
        publish(snapshot.focus?.key === entry.key ? null : snapshot.focus);
      };
    },
    setDock(element: HTMLElement | null) {
      dock = element;
      publish(snapshot.focus);
    },
    requestFocus,
    /** ⌘↵ in the composer: approve the oldest waiting card. False leaves the key to the composer. */
    approveOldest(): boolean {
      const [oldest, next] = ordered();
      if (!oldest) return false;
      const outcome = oldest.approve();
      if (outcome === "unavailable") return false;
      if (outcome === "approved" && next) requestFocus(next.key);
      return true;
    },
  };
}

export type ChatApprovalDockStore = ReturnType<typeof createChatApprovalDockStore>;

interface DockContextValue {
  store: ChatApprovalDockStore;
  /** "in <project> · <computer>" for the cards in this Chat. */
  context?: string;
  /** The Chat's agent for the Studio title ("claude wants to run a command"); the cards say "Matrix" without it. */
  agent?: string;
  chatId?: string;
  readApprovalDiff?: ReadChatApprovalDiff;
}

const DockContext = createContext<DockContextValue | null>(null);

/** Docking and the ⌘↵ shortcut are Studio-only: with `studio` off the cards keep the classic inline layout. */
export function ChatApprovalDockProvider({ studio, children, ...context }: Omit<DockContextValue, "store"> & { studio: boolean; children: ReactNode }) {
  const [store] = useState(createChatApprovalDockStore);
  return <DockContext.Provider value={studio ? { store, ...context } : null}>{children}</DockContext.Provider>;
}

export function useChatApprovalDock(): DockContextValue | null {
  return useContext(DockContext);
}

const noSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;

export function useChatApprovalDockSnapshot(store: ChatApprovalDockStore | undefined): ChatApprovalDockSnapshot {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? emptySnapshot, store?.getSnapshot ?? emptySnapshot);
}

/** ⌘↵ on macOS, Ctrl+↵ elsewhere; no other modifier. */
export function isApproveShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, mac = isMacPlatform()): boolean {
  return event.key === "Enter" && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;
}

/** The `aria-keyshortcuts` value for the approve shortcut. */
export function approveShortcutAria(mac = isMacPlatform()): string {
  return mac ? "Meta+Enter" : "Control+Enter";
}

const COMPOSER = '[data-slot="chat-composer"], [data-slot="shared-chat-composer"], .prompt-card';

/**
 * The dock above the composer. Mount it as a sibling of the composer: ⌘↵ from a composer inside the dock's parent
 * approves this Chat's oldest waiting card; with none waiting (or none this viewer can approve) the composer keeps ⌘↵.
 */
export function ChatApprovalDock() {
  const dock = useChatApprovalDock();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const store = dock?.store;
  useLayoutEffect(() => {
    if (!store || !element) return;
    store.setDock(element);
    return () => store.setDock(null);
  }, [store, element]);
  useLayoutEffect(() => {
    if (!store || !element) return;
    const ownerDocument = element.ownerDocument;
    // Capture phase, like PlanModeControl: runs before the composer's own Enter handling sends the draft.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !isApproveShortcut(event)) return;
      const composer = event.target instanceof Element ? event.target.closest(COMPOSER) : null;
      if (!composer || !element.parentElement?.contains(composer)) return;
      if (!store.approveOldest()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    ownerDocument.addEventListener("keydown", onKeyDown, true);
    return () => ownerDocument.removeEventListener("keydown", onKeyDown, true);
  }, [store, element]);
  if (!dock) return null;
  return <div ref={setElement} className="st-approval-dock ph-no-capture" data-chat-approval-dock="" />;
}

/** Where the reader was, so a card swapping for its marker above the viewport does not move the transcript. */
export interface TranscriptPlace {
  scroller: HTMLElement;
  scrollTop: number;
  height: number;
  above: boolean;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = view?.getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

export function captureTranscriptPlace(slot: HTMLElement): TranscriptPlace | null {
  const scroller = scrollParent(slot);
  if (!scroller) return null;
  const rect = slot.getBoundingClientRect();
  return { scroller, scrollTop: scroller.scrollTop, height: rect.height, above: rect.bottom <= scroller.getBoundingClientRect().top };
}

/**
 * Content below a slot that sits above the viewport moves by the slot's height change; scroll by the same amount.
 * Absolute, so a browser that already anchored the scroll position is not corrected twice.
 */
export function restoreTranscriptPlace(slot: HTMLElement, place: TranscriptPlace): void {
  if (!place.above) return;
  const delta = slot.getBoundingClientRect().height - place.height;
  if (delta !== 0) place.scroller.scrollTop = place.scrollTop + delta;
}
