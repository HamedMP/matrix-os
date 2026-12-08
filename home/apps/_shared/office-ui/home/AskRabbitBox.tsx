/**
 * "Ask a rabbit" on the office homes (spec 2788 HOME-7; Figma H.1–H.4): a
 * prompt with three suggestion chips and "Draft it". The app runs its own
 * Assistant with the prompt; nothing is saved or sent without a click. With no
 * AI access the box becomes the access prompt instead.
 *
 * The default rabbit's name and avatar come from WS-6 `rabbits.list({ default: true })`;
 * swarm-stub: until it lands the box says "a rabbit" with the Matrix mascot glyph.
 */
import { Rabbit, Sparkles } from "lucide-react";
import { useState } from "react";

export interface AskRabbitBoxProps {
  /** The example in the placeholder, e.g. `Draft an NDA for Northwind from our template`. */
  example: string;
  suggestions: readonly string[];
  onSubmit: (prompt: string) => void;
  /** Why the rabbit cannot help here (no AI access); replaces the box when set. */
  unavailable?: string | null;
  busy?: boolean;
  maxLength?: number;
  /** "Ask a rabbit to start one" (Docs, Sheets) or "Ask a rabbit to draft" (Mail). */
  lead?: string;
}

export const ASK_RABBIT_MAX_CHARS = 2_000;

export function AskRabbitBox({ example, suggestions, onSubmit, unavailable, busy = false, lead = "Ask a rabbit", maxLength = ASK_RABBIT_MAX_CHARS }: AskRabbitBoxProps) {
  const [prompt, setPrompt] = useState("");
  if (unavailable) {
    return (
      <section className="oui-rabbit-box oui-rabbit-box--off" aria-label="Ask a rabbit">
        <Rabbit size={22} aria-hidden="true" />
        <p className="oui-home__muted">{unavailable}</p>
      </section>
    );
  }
  const submit = (text: string) => {
    const trimmed = text.trim();
    if (trimmed === "" || busy) return;
    onSubmit(trimmed.slice(0, maxLength));
    setPrompt("");
  };
  return (
    <section className="oui-rabbit-box" aria-label="Ask a rabbit">
      <form className="oui-rabbit-box__row" onSubmit={(event) => { event.preventDefault(); submit(prompt); }}>
        <span className="oui-rabbit-box__avatar" aria-hidden="true"><Rabbit size={20} /></span>
        <input
          className="oui-rabbit-box__input"
          aria-label={lead}
          placeholder={`${lead}…`}
          title={example}
          value={prompt}
          maxLength={maxLength}
          onChange={(event) => setPrompt(event.target.value)}
          disabled={busy}
        />
        <button type="submit" className="oui-button oui-button--primary" disabled={busy || prompt.trim() === ""}>
          <Sparkles size={14} aria-hidden="true" /> Draft it
        </button>
      </form>
      <div className="oui-rabbit-box__chips">
        {suggestions.slice(0, 3).map((suggestion) => (
          <button key={suggestion} type="button" className="oui-rabbit-box__chip" onClick={() => submit(suggestion)} disabled={busy}>
            <Sparkles size={13} aria-hidden="true" /> {suggestion}
          </button>
        ))}
      </div>
    </section>
  );
}
