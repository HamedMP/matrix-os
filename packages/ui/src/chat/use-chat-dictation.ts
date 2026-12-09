"use client";

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { ChatDictationAction, ChatDictationView } from "../speech/chat-dictation-fixture.js";
import { isMacPlatform } from "../studio/primitives/primitive-model.js";
import { useKeepTranscriptPlace } from "./transcript-place.js";

/** 18.2's listening source: WS-14's fixture today, the live R10 port later, same shape. */
export interface ChatDictationSource {
  subscribe(listener: () => void): () => void;
  view(): ChatDictationView;
  start(): void;
  /** The transcript once, then idle; null when nothing was listening. */
  release(): string | null;
  cancel(): void;
  dispose(): void;
}

export interface ChatDraftSelection { start: number; end: number }

/** The host's draft editor. `S` is whatever the editor needs to find the selection again. */
export interface ChatDictationDraftPort<S> {
  /** The selection when listening starts. */
  capture(): S;
  /** Replace the captured selection with the transcript; returns the caret after it. */
  insert(saved: S, transcript: string): S;
  /** Focus the editor with this selection. The draft text is not touched. */
  restore(saved: S): void;
}

export interface ChatDictationController {
  view: ChatDictationView;
  /** Listening or finishing: the pill takes the editor's place and Send waits. */
  active: boolean;
  start(): void;
  finish(): void;
  cancel(): void;
  /** Absent when the view's action has nothing to do on this host. */
  onAction: ((action: ChatDictationAction) => void) | undefined;
  containerRef: RefObject<HTMLDivElement | null>;
  keyboard: {
    onKeyDown(event: KeyboardEvent<HTMLElement>): void;
    onKeyUp(event: KeyboardEvent<HTMLElement>): void;
    onBlur(event: FocusEvent<HTMLElement>): void;
  };
  mic: {
    onPointerDown(event: PointerEvent<HTMLElement>): void;
    onClick(event: MouseEvent<HTMLElement>): void;
  };
}

/** WS-14's voice flag; the composer mount also needs `studio_v2_chat`. */
export const STUDIO_V2_VOICE_FLAG = "studio_v2_voice";

/** A press shorter than this is a tap: listening continues until Finish. */
const HOLD_MS = 350;

/** Replace only the selection with the transcript and put the caret after it. */
export function insertDictatedText(draft: string, selection: ChatDraftSelection, transcript: string): { text: string; selection: ChatDraftSelection } {
  const clamp = (offset: number) => Math.max(0, Math.min(offset, draft.length));
  const start = clamp(Math.min(selection.start, selection.end));
  const end = clamp(Math.max(selection.start, selection.end));
  const caret = start + transcript.length;
  return { text: draft.slice(0, start) + transcript + draft.slice(end), selection: { start: caret, end: caret } };
}

/** Mod+E: ⌘E on macOS, Ctrl+E elsewhere. */
export function isChatDictationShortcut(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "code">, mac = isMacPlatform()): boolean {
  return (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey && event.code === "KeyE";
}

/** A plain textarea as the dictation draft; `write` sets the host's text and caret. Read only from handlers. */
export function useTextareaDictationPort(textareaRef: RefObject<HTMLTextAreaElement | null>, write: (text: string, caret: number) => void): ChatDictationDraftPort<ChatDraftSelection> {
  return {
    capture() {
      const element = textareaRef.current;
      const end = element?.value.length ?? 0;
      return { start: element?.selectionStart ?? end, end: element?.selectionEnd ?? end };
    },
    insert(saved, transcript) {
      const next = insertDictatedText(textareaRef.current?.value ?? "", saved, transcript);
      write(next.text, next.selection.start);
      return next.selection;
    },
    restore(saved) {
      const element = textareaRef.current;
      element?.focus({ preventScroll: true });
      element?.setSelectionRange(saved.start, saved.end);
    },
  };
}

const listening = (view: ChatDictationView) => view.state === "listening" || view.state === "finishing";

/**
 * Hold Mod+E (or the mic) to dictate into the draft (Figma 18.2). Releasing inserts the transcript at the saved
 * selection and never submits; Escape or Cancel leaves the draft exactly as it was. Null when `enabled` is off.
 */
export function useChatDictation<S>({ enabled, disabled = false, source, draft, onOpenSettings }: {
  enabled: boolean;
  /** Blocks starting, e.g. while the composer is disabled; a running dictation can still finish. */
  disabled?: boolean;
  source: ChatDictationSource;
  draft: ChatDictationDraftPort<S>;
  onOpenSettings?: () => void;
}): ChatDictationController | null {
  const view = useSyncExternalStore(source.subscribe, source.view, source.view);
  const port = useRef(draft);
  useLayoutEffect(() => { port.current = draft; });
  const saved = useRef<{ selection: S } | null>(null);
  const restorePending = useRef(false);
  const holding = useRef(false);
  const stopPointer = useRef<(() => void) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // The listening card is a different height from the idle one: the thread keeps the reader's place.
  useKeepTranscriptPlace(containerRef);

  useEffect(() => () => {
    stopPointer.current?.();
    source.dispose();
  }, [source]);
  useEffect(() => {
    if (!enabled) source.cancel();
  }, [enabled, source]);
  useLayoutEffect(() => {
    // The editor is hidden while listening, so the composer keeps focus for the key release and Escape.
    if (view.state === "listening") containerRef.current?.focus({ preventScroll: true });
    if (view.state === "idle" && restorePending.current) {
      restorePending.current = false;
      if (saved.current) port.current.restore(saved.current.selection);
    }
  }, [view.state]);

  if (!enabled) return null;

  const start = () => {
    if (disabled || listening(source.view())) return;
    saved.current = { selection: port.current.capture() };
    if (source.view().state !== "idle") source.cancel();
    source.start();
  };
  const finish = () => {
    holding.current = false;
    const transcript = source.release();
    if (transcript === null || !saved.current) return;
    saved.current = { selection: port.current.insert(saved.current.selection, transcript) };
    restorePending.current = true;
  };
  const cancel = () => {
    holding.current = false;
    if (source.view().state === "idle") return;
    source.cancel();
    restorePending.current = true;
  };
  const action = view.state === "denied" || view.state === "unavailable" || view.state === "error" ? view.action : undefined;
  const onAction = action === "retry" ? () => { source.cancel(); start(); }
    : action === "open-settings" && onOpenSettings ? () => { cancel(); onOpenSettings(); }
      : undefined;

  return {
    view,
    active: listening(view),
    start,
    finish,
    cancel,
    onAction,
    containerRef,
    keyboard: {
      onKeyDown(event) {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && source.view().state !== "idle") {
          event.preventDefault();
          event.stopPropagation();
          cancel();
          return;
        }
        if (!isChatDictationShortcut(event)) return;
        event.preventDefault();
        if (event.repeat || listening(source.view())) return;
        holding.current = true;
        start();
      },
      onKeyUp(event) {
        // macOS withholds the E keyup while ⌘ is down, so releasing the modifier also finishes.
        if (!holding.current || (event.code !== "KeyE" && event.key !== (isMacPlatform() ? "Meta" : "Control"))) return;
        event.preventDefault();
        finish();
      },
      onBlur(event) {
        if (!holding.current || event.currentTarget.contains(event.relatedTarget)) return;
        holding.current = false;
        source.cancel();
      },
    },
    mic: {
      onPointerDown(event) {
        if (event.button !== 0) return;
        // Keep focus where it is: the mic leaves the toolbar as soon as listening starts.
        event.preventDefault();
        start();
        if (!listening(source.view())) return;
        const doc = event.currentTarget.ownerDocument;
        const began = Date.now();
        stopPointer.current?.();
        const stop = () => {
          doc.removeEventListener("pointerup", release);
          doc.removeEventListener("pointercancel", release);
          stopPointer.current = null;
        };
        function release(up: Event) {
          stop();
          if (up.type === "pointercancel") cancel();
          else if (Date.now() - began >= HOLD_MS) finish();
        }
        doc.addEventListener("pointerup", release);
        doc.addEventListener("pointercancel", release);
        stopPointer.current = stop;
      },
      onClick(event) {
        // Pointer presses are handled on pointerdown; Enter or Space on the mic starts listening until Finish.
        if (event.detail === 0) start();
      },
    },
  };
}
