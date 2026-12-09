/**
 * "Ask about this" on a cell (spec 2788 ASK-1, ASK-2, ASK-4; Figma 38.6
 * `3173:2`, O.2): the chip at the active cell (or Mod+Shift+A /
 * Mod+Shift+K) opens the shared inline card at the active cell. It answers
 * with the cell's context (`askAboutCell`), records the exchange in the
 * workbook's Assistant conversation, and "Continue in Assistant" opens the
 * panel with the cell pinned. Nothing here edits the workbook.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Sparkles } from "lucide-react";
import {
  ASK_ABOUT_DEADLINE_MS, AskAboutCard, aiAccessMessage, askCardTitle, isAskAboutShortcut, placeAskCard, type AiAccess, type AskCardStatus,
} from "../../../../_shared/office-ui";
import { SheetsAgentError, type ExplainOutcome, type SheetSelection, type SheetsAi, type SheetsAssistant } from "../../agent";
import { askAboutCell, cellAskContext } from "../../agent/ask-context";
import { formatA1 } from "../../agent/engine";
import type { SheetGridController } from "../../grid";
import type { SheetSession } from "../../session/session";
import { logFailure } from "../bridge";
import { SHEETS_ASK_SUGGESTIONS } from "./SheetsAgentPanel";
import "./agent.css";

export interface SheetsAskAboutProps {
  session: SheetSession;
  controller: SheetGridController;
  /** The active cell, for the chip's label. */
  active: { row: number; col: number };
  ai: SheetsAi | null;
  aiAccess: AiAccess;
  /** The workbook's Assistant: an answer is kept in its conversation. */
  assistant: SheetsAssistant;
  /** The element the grid is drawn in; the card anchors to the cell inside it. */
  gridHost: () => HTMLElement | null;
  /** Opens the Assistant panel with the cell pinned as the context chip. */
  onContinue: (context: { label: string; selection: SheetSelection }) => void;
}

interface CardState {
  selection: SheetSelection;
  ref: string;
  quote: string;
  status: AskCardStatus;
  answer: string | null;
  failure: string | null;
}

type Outcome = { kind: "answered"; outcome: ExplainOutcome } | { kind: "failed"; message: string } | { kind: "cancelled" };

const CARD_GAP = 6;
const CHIP_GAP = 2;
const FAILED = "Something went wrong. Try again.";

/** The cell's box in window coordinates; the grid's box when the cell is scrolled out of view. */
function cellBox(host: HTMLElement | null, cell: { row: number; col: number }): { top: number; bottom: number; left: number } | null {
  const element = host?.querySelector<HTMLElement>(`[role="gridcell"][data-row="${cell.row}"][data-col="${cell.col}"]`) ?? host;
  const rect = element?.getBoundingClientRect();
  return rect ? { top: rect.top, bottom: rect.bottom, left: rect.left } : null;
}

/**
 * Where the chip sits inside the grid host (Figma O.2): just past the active cell's bottom-right
 * corner. Null while that cell is not drawn or is outside the host; the chip then keeps its corner.
 */
function chipPlace(host: HTMLElement | null, cell: { row: number; col: number }): { top: number; left: number } | null {
  const element = host?.querySelector<HTMLElement>(`[role="gridcell"][data-row="${cell.row}"][data-col="${cell.col}"]`);
  if (!host || !element) return null;
  const frame = host.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  if (box.bottom <= frame.top || box.top >= frame.bottom || box.right <= frame.left || box.left >= frame.right) return null;
  return { top: box.bottom - frame.top + CHIP_GAP, left: box.right - frame.left + CHIP_GAP };
}

/** The answer as paragraphs; a repeated line keeps its own key. */
function AnswerText({ text }: { text: string }) {
  const seen = new Map<string, number>();
  const paragraphs = text.split(/\n+/).filter((line) => line.trim() !== "").map((line) => {
    const count = (seen.get(line) ?? 0) + 1;
    seen.set(line, count);
    return { line, key: `${count}:${line}` };
  });
  return <div className="sheets-agent__answer">{paragraphs.map(({ line, key }) => <p key={key}>{line}</p>)}</div>;
}

export function SheetsAskAbout({ session, controller, active, ai, aiAccess, assistant, gridHost, onContinue }: SheetsAskAboutProps) {
  const [card, setCard] = useState<CardState | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** Which ask is current: a cancelled or superseded ask never updates the card. */
  const askId = useRef(0);
  const cardOpen = card !== null;
  const unavailable = ai === null ? "unavailable" : aiAccess;

  const open = useCallback(() => {
    // A second press while the card is open keeps its question and pending answer.
    if (cardOpen || !controller.commitEdit()) return;
    const current = controller.getSelection();
    const cell = current.active;
    const ref = formatA1(cell);
    const context = cellAskContext(session.workbook, current.sheet, cell);
    const quote = context.text.split("\n").slice(0, 2).join(" · ");
    const selection = { sheet: current.sheet, range: { start: cell, end: cell } };
    // AI off for Sheets: say so at once (with how to turn it on) instead of after a question.
    const off = unavailable !== "available" && unavailable !== "checking";
    setCard({ selection, ref, quote, status: off ? "failed" : "idle", answer: null, failure: off ? aiAccessMessage(unavailable, "Sheets", "sheets") : null });
  }, [cardOpen, controller, session, unavailable]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isAskAboutShortcut(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => () => abort.current?.abort(), []);

  // While the card is open it follows its cell when the grid scrolls or the window resizes.
  const [, setLayoutTick] = useState(0);
  useEffect(() => {
    if (!cardOpen) return undefined;
    const relayout = () => setLayoutTick((tick) => tick + 1);
    window.addEventListener("scroll", relayout, true);
    window.addEventListener("resize", relayout);
    return () => { window.removeEventListener("scroll", relayout, true); window.removeEventListener("resize", relayout); };
  }, [cardOpen]);

  // The chip follows the active cell (O.2): measured after each move, scroll and resize.
  const [chipAt, setChipAt] = useState<{ top: number; left: number } | null>(null);
  const { row: activeRow, col: activeCol } = active;
  useLayoutEffect(() => {
    const place = () => {
      const next = chipPlace(gridHost(), { row: activeRow, col: activeCol });
      setChipAt((current) => (current?.top === next?.top && current?.left === next?.left ? current : next));
    };
    place();
    // The grid draws its cells after it measures itself: place the chip again once they are there.
    const frame = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [gridHost, activeRow, activeCol]);

  const stop = () => {
    askId.current++;
    abort.current?.abort();
    abort.current = null;
  };

  const ask = (question: string) => {
    if (!card) return;
    if (ai === null || aiAccess !== "available") {
      setCard({ ...card, status: "failed", failure: aiAccessMessage(unavailable, "Sheets", "sheets") });
      return;
    }
    stop();
    const signal = new AbortController();
    abort.current = signal;
    const id = askId.current;
    setCard({ ...card, status: "asking", answer: null, failure: null });
    // The 60 s deadline ends the wait even if the model call itself never returns.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => { signal.abort(); resolve({ kind: "failed", message: "No answer" }); }, ASK_ABOUT_DEADLINE_MS);
    });
    const work = askAboutCell({ session, ai, signal: signal.signal, log: logFailure }, card.selection, question).then(
      (outcome): Outcome => ({ kind: "answered", outcome }),
      (error: unknown): Outcome => {
        if (signal.signal.aborted) return { kind: "cancelled" };
        if (error instanceof SheetsAgentError) return { kind: "failed", message: error.message };
        logFailure("asking about a cell failed", error);
        return { kind: "failed", message: FAILED };
      },
    );
    void Promise.race([work, deadline]).then((result) => {
      clearTimeout(timer);
      if (askId.current !== id) return;
      if (abort.current === signal) abort.current = null;
      if (result.kind === "answered") {
        assistant.recordAnswer(question, result.outcome);
        setCard((current) => current && { ...current, status: "answered", answer: result.outcome.text, failure: null });
      } else if (result.kind === "failed") {
        setCard((current) => current && { ...current, status: "failed", failure: result.message });
      }
    });
  };

  // ASK-1: back to the asked cell after moving elsewhere.
  const jumpTo = (selection: SheetSelection) => {
    controller.select(selection.range.start, selection.sheet);
    controller.focus();
  };

  // The exchange is already in the conversation (recorded when answered): Continue pins the cell and opens it.
  const continueInAssistant = () => {
    if (!card || card.status !== "answered") return;
    onContinue({ label: `Ask about ${card.ref}`, selection: card.selection });
    setCard(null);
  };

  const box = card ? cellBox(gridHost(), card.selection.range.start) : null;
  const at = box ? placeAskCard(box, { width: window.innerWidth, height: window.innerHeight }, CARD_GAP) : null;
  const style: CSSProperties = { position: "fixed", top: at?.top ?? 8, left: at?.left ?? 8, ...(at ? { maxHeight: at.maxHeight } : {}) };
  return (
    <>
      <button type="button" className="oui-ask-chip sheets-ask-chip" onClick={open}
        style={chipAt ? { top: chipAt.top, left: chipAt.left, right: "auto" } : undefined}>
        <Sparkles size={13} aria-hidden="true" /> Ask about {formatA1(active)}
      </button>
      {card && (
        <AskAboutCard
          style={style}
          title={askCardTitle("cell")}
          quote={card.quote}
          status={card.status}
          answer={card.answer !== null && (
            <>
              <AnswerText text={card.answer} />
              <button type="button" className="oui-button oui-button--ghost" onClick={() => jumpTo(card.selection)}>Go to {card.ref}</button>
            </>
          )}
          failure={card.failure}
          suggestions={SHEETS_ASK_SUGGESTIONS}
          pendingLabel="Reading the cell…"
          onAsk={ask}
          onCancel={() => { stop(); setCard((current) => current && { ...current, status: "failed", failure: "Stopped" }); }}
          onContinue={continueInAssistant}
          onClose={() => { stop(); setCard(null); }}
        />
      )}
    </>
  );
}
