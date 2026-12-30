/**
 * "Ask about this" in Docs (spec 2788 ASK-1, ASK-4; Figma 38.6 `3173:2`,
 * O.3): a chip floats over a selection (or Mod+Shift+A / Mod+Shift+K), and
 * opens an inline card that answers with paragraph citations through the
 * existing `askDocument`. "Continue in Assistant" moves the exchange into the
 * panel with the selection pinned as a context chip. Nothing here edits the
 * document.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  ASK_ABOUT_DEADLINE_MS, ASK_ABOUT_HISTORY_MAX, AskAboutCard, AskAboutChip, aiAccessMessage, askCardTitle, askContextLabel, isAskAboutShortcut,
  placeAskCard, useAiAccess, type AiAccessBridge, type AskCardStatus,
} from "../../../../_shared/office-ui";
import type { TextRange } from "../../../../_shared/office-engine/index";
import { askDocument, type AgentGenerate, type AnswerResult } from "../../agent/index";
import type { DocumentEditorController } from "../../editor/index";
import type { DocumentSession } from "../../session/index";
import type { DocumentSlot } from "../document-slot";
import { AnswerBody, type JumpTarget } from "./AgentCards";
import { ASK_CONTEXT_SUGGESTIONS, AssistantStore } from "./assistant-store";

export interface DocsAskAboutProps {
  session: DocumentSession;
  editor: DocumentEditorController | null;
  assistantSlot: DocumentSlot<AssistantStore>;
  /** Opens the side panel on the Assistant tab. */
  onOpenAssistant: () => void;
  /** The model call. Default `window.MatrixOS.ai.generate`. */
  generate?: AgentGenerate;
}

interface CardState {
  selection: TextRange;
  quote: string;
  label: string;
  at: { top: number; left: number };
  status: AskCardStatus;
  question: string;
  result: Extract<AnswerResult, { status: "answered" }> | null;
  failure: string | null;
}

const noSubscription = () => () => undefined;
const CHIP_GAP = 8;
/** Pointer overshoot the chip tolerates before it hides (spec 2788 §4 Coyote time). */
const CHIP_GRACE_MS = 120;

function bridgeGenerate(): AgentGenerate | null {
  const ai = typeof window === "undefined" ? undefined : window.MatrixOS?.ai;
  return ai && typeof ai.generate === "function" ? (input) => ai.generate(input) : null;
}

function logAsk(message: string, error: unknown): void {
  console.warn(message, error instanceof Error ? error.name : error);
}

/** Mod+Shift+K: accepted on every host (Mod+Shift+A too, but the browser takes it on Web). */
function shortcutLabel(): string {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return mac ? "⌘⇧K" : "Ctrl+Shift+K";
}

export function DocsAskAbout({ session, editor, assistantSlot, onOpenAssistant, generate }: DocsAskAboutProps) {
  const selection = useSyncExternalStore(editor?.subscribe ?? noSubscription, () => editor?.getSnapshot().selection ?? null);
  const [chipShown, setChipShown] = useState<TextRange | null>(null);
  const [card, setCard] = useState<CardState | null>(null);
  const controller = useRef<AbortController | null>(null);
  /** Which ask is current: a cancelled or superseded ask never updates the card. */
  const askId = useRef(0);
  // The host answers only apps the owner allowed: ask before offering the card.
  const access = useAiAccess(typeof window === "undefined" ? undefined : (window.MatrixOS as AiAccessBridge | undefined), generate !== undefined ? "available" : undefined);
  const history = useRef<Array<{ question: string; answer: string }>>([]);

  // The chip follows the selection, with a short grace so a brief overshoot does not flicker it away.
  useEffect(() => {
    if (selection !== null && !selection.collapsed) { setChipShown({ start: selection.start, end: selection.end }); return undefined; }
    const timer = setTimeout(() => setChipShown(null), CHIP_GRACE_MS);
    return () => clearTimeout(timer);
  }, [selection]);

  /** The selection's last line box in window coordinates, or null. */
  const anchorOf = useCallback((target: TextRange): { top: number; bottom: number; left: number } | null => {
    const rects = editor?.getRangeRects(target) ?? [];
    // Without line boxes (a collapsed layout), the paragraph itself anchors the chip.
    const last = rects[rects.length - 1] ?? editor?.getBlockElement(target.end.blockId)?.getBoundingClientRect();
    if (!last) return null;
    return { top: last.top, bottom: last.bottom, left: last.left };
  }, [editor]);
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  // While the card is open it follows its selection when the page scrolls or the window resizes.
  const [, setLayoutTick] = useState(0);
  const cardOpen = card !== null;
  useEffect(() => {
    if (!cardOpen) return undefined;
    const relayout = () => setLayoutTick((tick) => tick + 1);
    window.addEventListener("scroll", relayout, true);
    window.addEventListener("resize", relayout);
    return () => { window.removeEventListener("scroll", relayout, true); window.removeEventListener("resize", relayout); };
  }, [cardOpen]);

  const open = useCallback(() => {
    if (cardOpen) return;
    const live = editor?.getSnapshot().selection ?? null;
    const target = live !== null && !live.collapsed ? { start: live.start, end: live.end } : chipShown;
    if (!editor || !target) return;
    const quote = editor.getSelectedText().replace(/\s+/g, " ").trim().slice(0, 4_000);
    const rect = anchorOf(target);
    if (!rect || quote === "") return;
    const at = placeAskCard(rect, viewport(), CHIP_GAP);
    setCard({ selection: target, quote, label: askContextLabel({ kind: "text", text: quote, anchor: { label: "", ref: "" } }), at,
      // AI off for Docs: say so at once (with how to turn it on) instead of after a question.
      ...(access !== "available" && access !== "checking"
        ? { status: "failed" as const, question: "", result: null, failure: aiAccessMessage(access, "Docs", "docs") }
        : { status: "idle" as const, question: "", result: null, failure: null }) });
  }, [cardOpen, chipShown, editor, anchorOf, access]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isAskAboutShortcut(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => () => controller.current?.abort(), []);

  /** This document's Assistant conversation (the same store the side panel shows). */
  const documentStore = () => {
    const model = generate ?? bridgeGenerate();
    return assistantSlot.get(session.getState().documentKey, () => new AssistantStore({ session, generate: model ?? (() => Promise.reject(new Error("unavailable"))), getSelection: () => null, log: logAsk }));
  };

  const ask = (question: string) => {
    if (!card) return;
    const model = generate ?? bridgeGenerate();
    if (!model || access !== "available") {
      setCard({ ...card, status: "failed", question, failure: aiAccessMessage(model ? access : "unavailable", "Docs", "docs") });
      return;
    }
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const id = ++askId.current;
    const selection = card.selection;
    setCard({ ...card, status: "asking", question, result: null, failure: null });
    // The 60 s deadline ends the wait even if the model call itself never returns.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<AnswerResult>((resolve) => {
      timer = setTimeout(() => { abort.abort(); resolve({ status: "failed", reason: "unavailable", message: "No answer" }); }, ASK_ABOUT_DEADLINE_MS);
    });
    const work = askDocument({ session, generate: model, log: logAsk }, { question, selection, signal: abort.signal });
    void Promise.race([work, deadline]).then((result) => {
      clearTimeout(timer);
      if (askId.current !== id) return;
      if (result.status === "answered") {
        history.current = [...history.current, { question, answer: result.text }].slice(-ASK_ABOUT_HISTORY_MAX);
        documentStore().recordAnswer(question, result);
        setCard((current) => current && { ...current, status: "answered", result, failure: null });
      } else if (result.status !== "cancelled") {
        setCard((current) => current && { ...current, status: "failed", failure: result.status === "failed" ? result.message : "No answer" });
      }
    });
  };

  const jump = (target: JumpTarget) => {
    if (!editor) return;
    if (target.range !== null && editor.setSelection(target.range, { scroll: true })) return;
    editor.scrollTo(target.blockId);
  };

  // The exchange is already in the conversation (recorded when answered): Continue pins the selection and opens it.
  const continueInAssistant = () => {
    if (!card?.result) return;
    documentStore().setAskContext({ label: card.label, selection: card.selection });
    setCard(null);
    onOpenAssistant();
  };

  const chipRect = !card && chipShown ? anchorOf(chipShown) : null;
  const chipAt = chipRect ? { top: chipRect.bottom + CHIP_GAP, left: Math.max(8, chipRect.left) } : null;
  const cardRect = card ? anchorOf(card.selection) : null;
  const cardAt = card ? (cardRect ? placeAskCard(cardRect, viewport(), CHIP_GAP) : card.at) : null;
  const fixed = (at: { top: number; left: number; maxHeight?: number }): CSSProperties => ({ position: "fixed", top: at.top, left: at.left, ...(at.maxHeight ? { maxHeight: at.maxHeight } : {}) });
  return (
    <>
      {chipAt && <AskAboutChip style={fixed(chipAt)} onAsk={open} shortcut={shortcutLabel()} />}
      {card && (
        <AskAboutCard
          style={fixed(cardAt ?? card.at)}
          title={askCardTitle("text")}
          quote={card.quote}
          status={card.status}
          answer={card.result && <AnswerBody segments={card.result.segments} onJump={jump} />}
          failure={card.failure}
          suggestions={ASK_CONTEXT_SUGGESTIONS}
          onAsk={ask}
          onCancel={() => { askId.current++; controller.current?.abort(); setCard((current) => current && { ...current, status: "failed", failure: "Stopped" }); }}
          onContinue={continueInAssistant}
          onClose={() => { askId.current++; controller.current?.abort(); setCard(null); }}
        />
      )}
    </>
  );
}
