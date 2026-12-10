/**
 * The floating "Ask about this" chip (ASK-1) and the inline answer card
 * (ASK-4, Figma 38.6 `3173:2`). Presentation only: the app asks the model and
 * passes the answer back. The card closes on Escape or a click outside, keeps
 * Cancel visible while asking, and offers Retry when no answer came.
 */
import { MessageCircleQuestion, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { KeyHint } from "../Display";
import "./ask.css";

export interface AskAboutChipProps {
  style: CSSProperties;
  onAsk: () => void;
  /** "⌘⇧A" or "Ctrl+Shift+A", shown as a hint. */
  shortcut?: string;
}

export function AskAboutChip({ style, onAsk, shortcut }: AskAboutChipProps) {
  return (
    <button type="button" className="oui-ask-chip" style={style} onMouseDown={(event) => event.preventDefault()} onClick={onAsk}>
      <Sparkles size={14} aria-hidden="true" /> Ask about this
      {shortcut && <KeyHint keys={shortcut} />}
    </button>
  );
}

export type AskCardStatus = "idle" | "asking" | "answered" | "failed";

export interface AskAboutCardProps {
  style: CSSProperties;
  title: string;
  /** The quoted selection, shown small under the title. */
  quote: string;
  status: AskCardStatus;
  /** The rendered answer (citations become buttons in the app). */
  answer: ReactNode;
  /** Why there is no answer, when `status` is `failed`. */
  failure?: string | null;
  suggestions?: readonly string[];
  /** What the card says while it waits for the answer. */
  pendingLabel?: string;
  onAsk: (question: string) => void;
  onCancel: () => void;
  onContinue: () => void;
  onClose: () => void;
}

export function AskAboutCard({ style, title, quote, status, answer, failure, suggestions = [], pendingLabel = "Reading the document…", onAsk, onCancel, onContinue, onClose }: AskAboutCardProps) {
  const [question, setQuestion] = useState("");
  const [lastQuestion, setLastQuestion] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (card.current && event.target instanceof Node && !card.current.contains(event.target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  const ask = (text: string) => {
    const trimmed = text.trim();
    if (trimmed === "" || status === "asking") return;
    setLastQuestion(trimmed);
    onAsk(trimmed);
  };
  return (
    <div ref={card} className="oui-ask-card" style={style} role="dialog" aria-label={title}>
      <div className="oui-ask-card__head">
        <MessageCircleQuestion size={16} aria-hidden="true" />
        <strong>{title}</strong>
        <button type="button" className="oui-ask-card__close" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      <p className="oui-ask-card__quote">{quote}</p>
      <form className="oui-ask-card__form" onSubmit={(event) => { event.preventDefault(); ask(question); }}>
        <input ref={input} className="oui-ask-card__input" aria-label="Your question" placeholder="Ask a question about this…" value={question}
          maxLength={2_000} onChange={(event) => setQuestion(event.target.value)} disabled={status === "asking"} />
        {status === "asking"
          ? <button type="button" className="oui-button" onClick={onCancel}>Cancel</button>
          : <button type="submit" className="oui-button oui-button--primary" disabled={question.trim() === ""}>Ask</button>}
      </form>
      {status === "idle" && suggestions.length > 0 && (
        <div className="oui-ask-card__suggestions">
          {suggestions.map((suggestion) => (
            <button key={suggestion} type="button" className="oui-ask-card__suggestion" onClick={() => { setQuestion(suggestion); ask(suggestion); }}>{suggestion}</button>
          ))}
        </div>
      )}
      <div className="oui-ask-card__answer" aria-live="polite">
        {status === "asking" && <p className="oui-ask-card__muted">{pendingLabel}</p>}
        {status === "answered" && answer}
        {status === "failed" && (
          <p className="oui-ask-card__muted">
            {failure ?? "No answer"} — <button type="button" className="oui-home__link" onClick={() => ask(lastQuestion)}>Retry</button>
          </p>
        )}
      </div>
      {status === "answered" && (
        <div className="oui-ask-card__foot">
          <button type="button" className="oui-button oui-button--ghost" onClick={onContinue}><Sparkles size={14} aria-hidden="true" /> Continue in Assistant</button>
        </div>
      )}
    </div>
  );
}

export interface AskContextChipProps {
  label: string;
  onRemove: () => void;
}

/** The selection pinned in the Assistant panel (M.3, O.2): "Ask about B3 ×". */
export function AskContextChip({ label, onRemove }: AskContextChipProps) {
  return (
    <span className="oui-ask-context">
      <Sparkles size={13} aria-hidden="true" />
      <span className="oui-ask-context__label">{label}</span>
      <button type="button" className="oui-ask-context__remove" aria-label={`Remove ${label}`} onClick={onRemove}><X size={12} /></button>
    </span>
  );
}
