import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Check, Copy, Search } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import {
  citationLabel,
  droppedGoogleNote,
  formatResearchMeta,
  RESEARCH_LIMITS,
  researchTabTitle,
  researchTopic,
  resolveCitations,
  searchedSummary,
  sourceOrigin,
  type ResearchClient,
  type ResearchPresentation,
  type ResearchResult,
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
  /** Opens Settings → Agents & providers (the `no_route` state). */
  onOpenSettings?: () => void;
}

const COPIED_MS = 1500;

function AnswerBlock({ result, presentation, highlighted, onCite }: {
  result: ResearchResult; presentation?: ResearchPresentation; highlighted: number | null; onCite(n: number): void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const { text, chips } = resolveCitations(result.answer ?? "", result.sources);
  const meta = formatResearchMeta(result.route, result.durationMs);
  const copy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    }, (error: unknown) => {
      console.warn("[research] copy failed", error instanceof Error ? error.name : "UnknownError");
    });
  };
  return (
    <div className="mxr-answer">
      <p className="mxr-answer-text">{text}</p>
      <div className="mxr-meta">
        <IconButton icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy answer"} onClick={copy} />
        {meta ? <span>{meta}</span> : null}
      </div>
      {chips.length > 0 ? (
        <ul className="mxr-chips" aria-label="Citations">
          {chips.map((source) => (
            <li key={source.n}>
              <button type="button" className="st-pill mxr-chip" data-tone="info" aria-pressed={highlighted === source.n}
                title={source.title} onClick={() => onCite(source.n)}>
                {citationLabel(source, presentation)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function SourcesPanel({ state, presentation, highlighted }: { state: ResearchState; presentation?: ResearchPresentation; highlighted: number | null }) {
  const result = state.phase === "done" ? state.result : null;
  const sources = result?.sources ?? [];
  const searched = result ? searchedSummary(result.scope.searched) : null;
  const dropped = result ? droppedGoogleNote(result.scope.droppedGoogle, result.route) : null;
  return (
    <section className="mxr-sources" aria-labelledby="mxr-sources-title">
      <h2 id="mxr-sources-title" className="mxr-sources-title">Searched</h2>
      {state.phase === "loading" ? (
        <div className="mxr-source-skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : sources.length > 0 ? (
        <ul className="mxr-source-list">
          {sources.map((source) => {
            const { origin, icon } = sourceOrigin(source, presentation);
            return (
              <li key={source.n} className="mxr-source" aria-current={highlighted === source.n ? "true" : undefined}>
                <span className="mxr-source-icon" data-icon={icon}><ResearchSourceIcon kind={icon} /></span>
                <span className="mxr-source-title" title={source.title}>{source.title}</span>
                <span className="mxr-source-origin">{origin}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mxr-note">{result ? "No sources matched." : "Sources appear here after you ask."}</p>
      )}
      {searched ? <p className="mxr-note">{searched}</p> : null}
      {dropped ? <p className="mxr-note">{dropped}</p> : null}
      <p className="mxr-note">Agentic retrieval: plans queries, reads, and cites every claim.</p>
    </section>
  );
}

function Alert({ children, onRetry }: { children: ReactNode; onRetry(): void }) {
  return (
    <p className="mxr-alert" role="alert">
      {children}
      <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={onRetry}>Retry</button>
    </p>
  );
}

/** Every outcome other than an answer: WS-7's statuses, plus the client's own failure and deadline. */
function StatusLine({ state, onRetry, onOpenSettings }: { state: ResearchState; onRetry(): void; onOpenSettings?: () => void }) {
  const outcome = state.phase === "done" ? state.result.status : state.phase;
  switch (outcome) {
    case "ungrounded": return <p className="mxr-status">Couldn't ground an answer in your sources. The closest matches are under Searched.</p>;
    case "no_sources": return <p className="mxr-status">Nothing you can search matched that question.</p>;
    case "no_route": return (
      <p className="mxr-status">
        Answering needs an AI route. Add a model in Agents & providers; your matches are under Searched.
        {onOpenSettings ? <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={onOpenSettings}>Open Agents & providers</button> : null}
      </p>
    );
    case "failed": return <Alert onRetry={onRetry}>Couldn't research that. Try again.</Alert>;
    case "timed_out": return <Alert onRetry={onRetry}>No answer —</Alert>;
    case "answered": case "idle": case "loading": return null;
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** Research (Figma 38.7 `3152:107560`): ask once across files, mail and connected knowledge; every claim cites a source. */
export function ResearchView({ client, initialQuery, deadlineMs, onTitleChange, onOpenSettings }: ResearchViewProps) {
  const { state, ask, cancel } = useResearch(client, deadlineMs);
  const [draft, setDraft] = useState("");
  const [highlight, setHighlight] = useState<{ result: ResearchResult; n: number } | null>(null);
  const result = state.phase === "done" ? state.result : null;
  const highlighted = highlight && highlight.result === result ? highlight.n : null;
  const presentation = client.presentation;

  /** Asks, then names the host tab after the question's topic. */
  const research = (question: string) => ask(question, (_result, asked) => onTitleChange?.(researchTabTitle(researchTopic(asked, presentation))));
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
    const question = cancel();
    if (question) setDraft(question);
  };
  const retry = () => { if (state.phase !== "idle") research(state.question); };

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
              <p className="mxr-question">{state.question}</p>
            )}
            {state.phase === "loading" ? (
              <div className="mxr-loading">
                <div className="mxr-skeleton" role="status" aria-label="Researching"><span /><span /><span /></div>
                <button type="button" className="st-btn" data-size="sm" data-variant="outline" onClick={onCancel}>Cancel</button>
              </div>
            ) : null}
            {result?.status === "answered" ? (
              <AnswerBlock result={result} presentation={presentation} highlighted={highlighted} onCite={(n) => setHighlight({ result, n })} />
            ) : null}
            <StatusLine state={state} onRetry={retry} onOpenSettings={onOpenSettings} />
          </div>
          <form className="mxr-composer" onSubmit={submit}>
            <textarea className="mxr-input" rows={1} value={draft} maxLength={RESEARCH_LIMITS.questionChars}
              placeholder="Ask about your files, mail and tools" aria-label="Ask a research question"
              onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
            <button type="submit" className="mxr-send" aria-label="Research" disabled={!draft.trim()}>
              <ArrowUp size={14} aria-hidden="true" />
            </button>
          </form>
        </div>
        <SourcesPanel state={state} presentation={presentation} highlighted={highlighted} />
      </div>
    </section>
  );
}
