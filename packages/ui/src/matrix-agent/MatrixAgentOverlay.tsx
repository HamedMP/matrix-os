"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, ChevronDown, ExternalLink, Mic } from "lucide-react";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import { activeContext } from "./context.js";
import { RabbitGlyph } from "./RabbitGlyph.js";
import { ContextChips } from "./ContextChips.js";
import { QuickStarts } from "./QuickStarts.js";
import { MAX_OVERLAY_TRANSCRIPT, type MatrixAgentChatPort, type MatrixAgentTranscriptItem } from "./chat-port.js";

export interface MatrixAgentBodyProps {
  port: MatrixAgentChatPort;
  /** The shell's inline setup actions, rendered only in the open rabbit. */
  onboardingContent?: ReactNode;
  /** The owner's first name for "Hey Hamed"; the greeting drops it when unknown. */
  greetingName?: string;
  /** The agent's recent turns in its Chat; shown in place of the greeting once there are any. */
  transcript?: readonly MatrixAgentTranscriptItem[];
  /** True while the agent is answering. */
  working?: boolean;
  /** "Matrix AI · Change" opens model settings; without it the line only names the model. */
  onChangeModel?: () => void;
  /** "Connect apps first", shown when the owner has no integrations. */
  onConnectApps?: () => void;
  /** The titlebar/composer mic: starts talk (WS-14 B). Hidden until talk is available. */
  onTalk?: () => void;
  /** Why there is no mic (e.g. "Update your computer to use talk."); typing is unaffected. */
  talkNotice?: string;
  /** The model's display name; never a provider name. */
  modelLabel?: string;
}

type SendState = { status: "idle" } | { status: "failed"; message: string };

function Composer({ port, onTalk, focusKey }: { port: MatrixAgentChatPort; onTalk?: () => void; focusKey: number }) {
  const store = useMatrixAgentStore();
  const draft = useMatrixAgent((snapshot) => snapshot.draft);
  const [send, setSend] = useState<SendState>({ status: "idle" });
  // The sending guard lives in the store: closing or switching surfaces mid-send keeps Send off.
  const sending = useMatrixAgent((snapshot) => snapshot.sending);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { input.current?.focus(); }, [focusKey]);

  const submit = async () => {
    const text = draft.trim();
    const snapshot = store.getSnapshot();
    if (!text || snapshot.sending) return;
    const context = activeContext(snapshot.context, snapshot.dismissedContext);
    if (!port.submit) {
      // This renderer sends from the Chat tab; the draft goes there intact.
      if (port.openChatTab({ draft: snapshot.draft, context })) { store.consumeTurn(); store.close(); }
      return;
    }
    store.setSending(true);
    setSend({ status: "idle" });
    try {
      const accepted = await port.submit({ text, context });
      if (!accepted) { setSend({ status: "failed", message: "Couldn't send. Your message is still here." }); return; }
      // Clear only after the server accepted the turn, and only if the owner did not keep typing.
      if (store.getSnapshot().draft === snapshot.draft) store.consumeTurn();
      else store.restoreContext();
    } catch (error: unknown) {
      console.warn("[matrix-agent] send failed:", error instanceof Error ? error.name : typeof error);
      setSend({ status: "failed", message: "Couldn't send. Your message is still here." });
    } finally {
      store.setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  return <div className="matrix-agent-composer-wrap">
    {send.status === "failed" ? <p role="alert" className="matrix-agent-error">{send.message}</p> : null}
    <div className="matrix-agent-composer" data-matrix-composer="">
      <textarea ref={input} aria-label="Message Matrix" placeholder="Or type what you need…" rows={1} value={draft}
        onChange={(event) => { store.setDraft(event.target.value); if (send.status === "failed") setSend({ status: "idle" }); }} onKeyDown={onKeyDown} />
      {onTalk ? <button type="button" aria-label="Talk to Matrix" className="matrix-agent-icon-button" onClick={onTalk}><Mic size={15} aria-hidden="true" /></button> : null}
      <button type="button" aria-label="Send" className="matrix-agent-send" disabled={!draft.trim() || sending} onClick={() => { void submit(); }}>
        <ArrowUp size={15} aria-hidden="true" />
      </button>
    </div>
  </div>;
}

function Transcript({ items, working }: { items: readonly MatrixAgentTranscriptItem[]; working: boolean }) {
  return <ol className="matrix-agent-transcript" aria-label="Recent messages" aria-live="polite">
    {items.slice(-MAX_OVERLAY_TRANSCRIPT).map((item) => (
      <li key={item.id} data-role={item.role}><span className="matrix-agent-transcript-who">{item.role === "user" ? "You" : "Matrix"}</span><p>{item.text}</p></li>
    ))}
    {working ? <li data-role="assistant" aria-label="Matrix is working"><span className="matrix-agent-transcript-who">Matrix</span><p className="matrix-agent-working">Working…</p></li> : null}
  </ol>;
}

/** The agent's body, shared by the overlay (18.4) and the Studio side panel (16.1). */
export function MatrixAgentBody({ port, onboardingContent, greetingName, transcript = [], working = false, onChangeModel, onConnectApps, onTalk, talkNotice, modelLabel = "Matrix AI" }: MatrixAgentBodyProps) {
  const store = useMatrixAgentStore();
  const context = useMatrixAgent((snapshot) => snapshot.context);
  const dismissed = useMatrixAgent((snapshot) => snapshot.dismissedContext);
  const openGeneration = useMatrixAgent((snapshot) => snapshot.openGeneration);
  const [focusKey, setFocusKey] = useState(0);
  // Like a prefill, a quick start never replaces words the owner already typed.
  const pick = (prompt: string) => {
    const current = store.getSnapshot().draft;
    store.setDraft(current.trim() ? `${current}\n\n${prompt}` : prompt);
    setFocusKey((key) => key + 1);
  };
  const hasTranscript = transcript.length > 0 || working;
  return <>
    <div className="matrix-agent-body">
      {hasTranscript ? <Transcript items={transcript} working={working} /> : <>
        <h2 className="matrix-agent-greeting">{greetingName ? `Hey ${greetingName}` : "Hey there"}</h2>
        <p className="matrix-agent-intro">I work across your computers, chats, files and apps, even while you are away. What should I start on?</p>
      </>}
      <ContextChips context={context} dismissed={dismissed} onDismiss={(key) => store.dismissContext(key)} />
      {hasTranscript ? null : <QuickStarts onPick={pick} />}
      {onConnectApps && !hasTranscript ? <button type="button" className="matrix-agent-link" onClick={onConnectApps}>Connect apps first</button> : null}
      {onboardingContent}
      <Composer port={port} onTalk={onTalk} focusKey={openGeneration + focusKey} />
      {!onTalk && talkNotice ? <p className="matrix-agent-talk-notice" role="note">{talkNotice}</p> : null}
    </div>
    <footer className="matrix-agent-footer">
      <span>{modelLabel}{onChangeModel ? <> · <button type="button" className="matrix-agent-link" onClick={onChangeModel}>Change</button></> : null}</span>
      <kbd aria-label="Shortcut Command J">⌘J</kbd>
    </footer>
  </>;
}

function Header({ onOpenTab, onClose, extra }: { onOpenTab: () => void; onClose?: () => void; extra?: ReactNode }) {
  return <header className="matrix-agent-header">
    <span className="matrix-agent-title"><RabbitGlyph size={15} /><span id="matrix-agent-title">Matrix</span></span>
    <span className="matrix-agent-header-actions">
      <button type="button" className="matrix-agent-pill" onClick={onOpenTab}><ExternalLink size={13} aria-hidden="true" />Open as chat tab</button>
      {extra}
      {onClose ? <button type="button" aria-label="Minimize Matrix" className="matrix-agent-icon-button" onClick={onClose}><ChevronDown size={15} aria-hidden="true" /></button> : null}
    </span>
  </header>;
}

function useOpenChatTab(port: MatrixAgentChatPort) {
  const store = useMatrixAgentStore();
  return () => {
    const snapshot = store.getSnapshot();
    const context = activeContext(snapshot.context, snapshot.dismissedContext);
    // OV-5: the draft moves to the Chat tab; it leaves the overlay only once the tab took it.
    if (port.openChatTab({ draft: snapshot.draft, context })) { store.consumeTurn(); store.close(); }
  };
}

function closeOnEscape(event: Pick<globalThis.KeyboardEvent, "key" | "defaultPrevented" | "stopPropagation">, close: () => void) {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.stopPropagation();
  close();
}

/**
 * The expanded Matrix agent over any view (Figma 18.4, 3081:32840). Escape closes it
 * and focus returns to whatever had it before; ⌘J toggles it (see useMatrixAgentShortcut).
 */
export function MatrixAgentOverlay({ zIndex, ...props }: MatrixAgentBodyProps & { zIndex: number }) {
  const store = useMatrixAgentStore();
  const visible = useMatrixAgent((snapshot) => snapshot.open && snapshot.surface === "overlay");
  const openGeneration = useMatrixAgent((snapshot) => snapshot.openGeneration);
  const opener = useRef<Element | null>(null);
  const openChatTab = useOpenChatTab(props.port);
  // Layout effects run before the composer's focus effect, so this still sees the opener.
  useLayoutEffect(() => {
    if (visible) opener.current = document.activeElement;
  }, [visible, openGeneration]);
  useEffect(() => {
    if (visible) return;
    const target = opener.current;
    opener.current = null;
    if (target instanceof HTMLElement && target.isConnected) target.focus();
  }, [visible]);
  // Light dismiss (UX guide): a press outside closes it with the draft kept, and the pressed
  // window keeps focus. Its own triggers (the rabbit mark) toggle it instead.
  const dialog = useRef<HTMLDialogElement>(null);
  const reactEscape = useRef<globalThis.KeyboardEvent | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!visible || !element) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // The shell can portal setup into this DOM subtree from outside the dialog's React tree.
      // Within our own tree, descendant React handlers get first refusal in the bubble phase.
      if (event !== reactEscape.current) closeOnEscape(event, store.close);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || dialog.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-matrix-agent-trigger]")) return;
      opener.current = null;
      store.close();
    };
    element.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      element.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      reactEscape.current = null;
    };
  }, [visible, store]);
  if (!visible) return null;
  // A non-modal <dialog>: the page behind stays usable, as in 18.4.
  return <dialog ref={dialog} open aria-labelledby="matrix-agent-title" className="matrix-agent-overlay ph-no-capture" style={{ zIndex }}
    onKeyDownCapture={(event) => { if (event.key === "Escape") reactEscape.current = event.nativeEvent; }}
    onKeyDown={(event) => closeOnEscape(event, store.close)} onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
    <Header onOpenTab={openChatTab} onClose={() => store.close()} />
    <MatrixAgentBody {...props} />
  </dialog>;
}

/** OV-6: the same agent docked in the Studio side panel (16.1). Same store, same draft, same chat. */
export function MatrixAgentPanel(props: MatrixAgentBodyProps) {
  const visible = useMatrixAgent((snapshot) => snapshot.open && snapshot.surface === "panel");
  const openChatTab = useOpenChatTab(props.port);
  if (!visible) return null;
  return <section aria-labelledby="matrix-agent-title" className="matrix-agent-panel ph-no-capture">
    <Header onOpenTab={openChatTab} />
    <MatrixAgentBody {...props} />
  </section>;
}
