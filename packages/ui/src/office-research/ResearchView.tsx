import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, Check, Copy, Search } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import {
  formatResearchMeta,
  RESEARCH_LIMITS,
  RESEARCH_ORIGIN_LABELS,
  researchTabTitle,
  researchTopic,
  type ResearchAnswer,
  type ResearchClient,
} from "./research-model.js";
import { ResearchSourceIcon } from "./ResearchSourceIcon.js";
import { useResearch, type ResearchState } from "./use-research.js";
import "./research.css";

export interface ResearchViewProps {
  client: ResearchClient;
  /** A question to ask on open. */
  initialQuery?: string;
  /** Overrides the 60 s answer deadline (tests, captures). */
  deadlineMs?: number;
  /** "Research · <topic>" once a question is answered, for the host's tab title. */
  onTitleChange?: (title: string) => void;
}

const COPIED_MS = 1500;

function AnswerBlock({ answer, highlighted, onCite }: { answer: ResearchAnswer; highlighted: string | null; onCite(sourceId: string): void }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(answer.answer).then(() => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    }, (error: unknown) => {
      console.warn("[research] copy failed", error instanceof Error ? error.name : "UnknownError");
    });
  };
  return (
    <div className="mxr-answer">
      <p className="mxr-answer-text">{answer.answer}</p>
      <div className="mxr-meta">
        <IconButton icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy answer"} onClick={copy} />
        <span>{formatResearchMeta(answer)}</span>
      </div>
      {answer.citations.length > 0 ? (
        <ul className="mxr-chips" aria-label="Citations">
          {answer.citations.map((citation) => (
            <li key={citation.id}>
              <button type="button" className="st-pill mxr-chip" data-tone="info" aria-pressed={highlighted === citation.sourceId}
                onClick={() => onCite(citation.sourceId)}>
                {citation.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function SourcesPanel({ state, highlighted }: { state: ResearchState; highlighted: string | null }) {
  const sources = state.phase === "answered" ? state.answer.sources : [];
  return (
    <section className="mxr-sources" aria-labelledby="mxr-sources-title">
      <h2 id="mxr-sources-title" className="mxr-sources-title">Searched</h2>
      {state.phase === "loading" ? (
        <div className="mxr-source-skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : sources.length > 0 ? (
        <ul className="mxr-source-list">
          {sources.map((source) => (
            <li key={source.id} className="mxr-source" aria-current={highlighted === source.id ? "true" : undefined}>
              <span className="mxr-source-icon" data-origin={source.origin}><ResearchSourceIcon origin={source.origin} /></span>
              <span className="mxr-source-title" title={source.title}>{source.title}</span>
              <span className="mxr-source-origin">{RESEARCH_ORIGIN_LABELS[source.origin]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mxr-note">{state.phase === "answered" ? "No sources matched." : "Sources appear here after you ask."}</p>
      )}
      <p className="mxr-note">Agentic retrieval: plans queries, reads, and cites every claim.</p>
    </section>
  );
}

/** Research (Figma 38.7 `3152:107560`): ask once across files, mail and connected knowledge; every claim cites a source. */
export function ResearchView({ client, initialQuery, deadlineMs, onTitleChange }: ResearchViewProps) {
  const { state, ask, cancel } = useResearch(client, deadlineMs);
  const [draft, setDraft] = useState("");
  const [highlight, setHighlight] = useState<{ answer: ResearchAnswer; sourceId: string } | null>(null);
  const answer = state.phase === "answered" ? state.answer : null;
  const highlighted = highlight && highlight.answer === answer ? highlight.sourceId : null;

  /** Asks, then names the host tab after the answer's topic. */
  const research = (query: string) => ask(query, (reply, asked) => onTitleChange?.(researchTabTitle(researchTopic(reply, asked))));
  const askInitial = useEffectEvent(research);
  useEffect(() => { if (initialQuery) askInitial(initialQuery); }, [initialQuery]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!draft.trim()) return;
    research(draft);
    setDraft("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
  };
  const onCancel = () => {
    const query = cancel();
    if (query) setDraft(query);
  };

  return (
    <section className="mxr-root st-root" aria-label="Research">
      <header className="mxr-header">
        <span className="mxr-title">Research</span>
        <span className="mxr-subtitle">Files, mail and connected knowledge</span>
      </header>
      <div className="mxr-body">
        <div className="mxr-main">
          <div className="mxr-thread" aria-busy={state.phase === "loading"}>
            {state.phase === "idle" ? (
              <EmptyState icon={Search} title="Ask across your work"
                description="Research reads your files, mail and connected tools, then answers with a source for every claim." />
            ) : (
              <p className="mxr-question">{state.query}</p>
            )}
            {state.phase === "loading" ? (
              <div className="mxr-loading">
                <div className="mxr-skeleton" role="status" aria-label="Researching"><span /><span /><span /></div>
                <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={onCancel}>Cancel</button>
              </div>
            ) : null}
            {answer ? (
              <AnswerBlock answer={answer} highlighted={highlighted} onCite={(sourceId) => setHighlight({ answer, sourceId })} />
            ) : null}
            {state.phase === "failed" ? (
              <p className="mxr-alert" role="alert">
                Couldn't research that. Try again.
                <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={() => research(state.query)}>Retry</button>
              </p>
            ) : null}
            {state.phase === "timed_out" ? (
              <p className="mxr-alert" role="alert">
                No answer —
                <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={() => research(state.query)}>Retry</button>
              </p>
            ) : null}
          </div>
          <form className="mxr-composer" onSubmit={submit}>
            <textarea className="mxr-input" rows={1} value={draft} maxLength={RESEARCH_LIMITS.queryChars}
              placeholder="Ask about your files, mail and tools" aria-label="Ask a research question"
              onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
            <button type="submit" className="mxr-send" aria-label="Research" disabled={!draft.trim()}>
              <ArrowUp size={14} aria-hidden="true" />
            </button>
          </form>
        </div>
        <SourcesPanel state={state} highlighted={highlighted} />
      </div>
    </section>
  );
}
