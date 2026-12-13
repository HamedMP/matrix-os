import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check, ClipboardX, Copy, Search } from "lucide-react";
import { ChatPromptInput } from "../chat/composer/ChatPromptInput.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Pill } from "../studio/primitives/Pill.js";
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
  type ResearchSource,
} from "./research-model.js";
import { ResearchSourceIcon } from "./ResearchSourceIcon.js";
import { researchRetrieval, useResearch, type ResearchState } from "./use-research.js";
import "./research.css";

export interface ResearchViewProps {
  /** WS-7's Brain client (`ask` + `askSources`). */
  client: ResearchClient;
  /** Fixture only: the seeded Figma connector rows, chip labels and topic. Its presence marks a sample answer. */
  presentation?: ResearchPresentation;
  /** A question to ask on open. */
  initialQuery?: string;
  /** Overrides WS-7's 30 s ask deadline (tests). */
  deadlineMs?: number;
  /** "Research · <topic>" once a question is answered, for the host's tab title. */
  onTitleChange?: (title: string) => void;
  /** Opens Settings → Agents & providers (the `no_route` state). */
  onOpenSettings?: () => void;
}

const COPY_FEEDBACK_MS = 1500;
const COPY_LABEL = { idle: "Copy answer", copied: "Copied", failed: "Couldn't copy" } as const;
const COPY_ICON = { idle: Copy, copied: Check, failed: ClipboardX } as const;

function AnswerBlock({ result, presentation, highlighted, onCite }: {
  result: ResearchResult; presentation?: ResearchPresentation; highlighted: number | null; onCite(n: number): void;
}) {
  const [copy, setCopy] = useState<keyof typeof COPY_LABEL>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const { text, chips } = resolveCitations(result.answer ?? "", result.sources);
  const meta = formatResearchMeta(result.route, result.durationMs);
  const canCopy = typeof navigator !== "undefined" && Boolean(navigator.clipboard);
  const show = (next: keyof typeof COPY_LABEL) => {
    setCopy(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopy("idle"), COPY_FEEDBACK_MS);
  };
  const copyAnswer = () => {
    navigator.clipboard.writeText(text).then(() => show("copied"), (error: unknown) => {
      console.warn("[research] copy failed", error instanceof Error ? error.name : "UnknownError");
      show("failed");
    });
  };
  return (
    <div className="mxr-answer">
      <p className="mxr-answer-text">{text}</p>
      <div className="mxr-meta">
        {canCopy ? <IconButton icon={COPY_ICON[copy]} label={COPY_LABEL[copy]} onClick={copyAnswer} /> : null}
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

/** What an empty Searched panel says: an invitation only before the first question. */
const EMPTY_SOURCES_COPY: Record<ResearchState["phase"], string> = {
  idle: "Sources appear here after you ask.",
  loading: "",
  done: "No sources matched.",
  failed: "No sources came back.",
  timed_out: "No sources came back.",
};

function SourcesPanel({ state, presentation, highlighted, listRef }: {
  state: ResearchState; presentation?: ResearchPresentation; highlighted: number | null; listRef: RefObject<HTMLUListElement | null>;
}) {
  const result = state.phase === "done" ? state.result : null;
  const retrieval = researchRetrieval(state);
  const sources: readonly ResearchSource[] = retrieval?.sources ?? [];
  const searched = retrieval ? searchedSummary(retrieval.searched) : null;
  const dropped = result ? droppedGoogleNote(result.scope.droppedGoogle, result.route) : null;
  let body: ReactNode;
  if (sources.length > 0) {
    body = (
      <ul className="mxr-source-list" ref={listRef}>
        {sources.map((source) => {
          const { origin, icon } = sourceOrigin(source, presentation);
          return (
            <li key={source.n} className="mxr-source" data-source-n={source.n} aria-current={highlighted === source.n ? "true" : undefined}>
              <span className="mxr-source-icon" data-icon={icon}><ResearchSourceIcon kind={icon} /></span>
              <span className="mxr-source-title" title={source.title}>{source.title}</span>
              <span className="mxr-source-origin">{origin}</span>
            </li>
          );
        })}
      </ul>
    );
  } else if (state.phase === "loading") {
    body = <div className="mxr-source-skeleton" aria-hidden="true"><span /><span /><span /></div>;
  } else {
    body = <p className="mxr-note">{EMPTY_SOURCES_COPY[state.phase]}</p>;
  }
  return (
    <section className="mxr-sources" aria-labelledby="mxr-sources-title">
      <h2 id="mxr-sources-title" className="mxr-sources-title">Searched</h2>
      {body}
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

/**
 * Every outcome other than an answer: WS-7's statuses, plus the client's own failure and deadline.
 * swarm-stub: brainAskStatusCopy from WS-7 efbc0d1e60 — once integrated, take the status text from it
 * and keep only Research's own actions here.
 */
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
    case "failed": return <Alert onRetry={onRetry}>{state.phase === "failed" ? state.message : "Couldn't research that right now."}</Alert>;
    case "timed_out": return <Alert onRetry={onRetry}>Answer timed out.</Alert>;
    case "answered": case "idle": case "loading": return null;
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** Research (Figma 38.7 `3152:107560`): ask once across files, mail and connected knowledge; every claim cites a source. */
export function ResearchView({ client, presentation, initialQuery, deadlineMs, onTitleChange, onOpenSettings }: ResearchViewProps) {
  const { state, ask, cancel } = useResearch(client, deadlineMs);
  const [draft, setDraft] = useState("");
  const [focusInput, setFocusInput] = useState(0);
  const [highlight, setHighlight] = useState<{ result: ResearchResult; n: number } | null>(null);
  const thread = useRef<HTMLDivElement>(null);
  const sourceList = useRef<HTMLUListElement>(null);
  const result = state.phase === "done" ? state.result : null;
  const highlighted = highlight && highlight.result === result ? highlight.n : null;

  /** Asks, then names the host tab after the question's topic. */
  const research = (question: string) => ask(question, (_result, asked) => onTitleChange?.(researchTabTitle(researchTopic(asked, presentation))));
  const askInitial = useEffectEvent(research);
  useEffect(() => { if (initialQuery) askInitial(initialQuery); }, [initialQuery]);

  const submit = () => {
    if (!draft.trim()) return;
    research(draft);
    setDraft("");
  };
  const stop = () => {
    const question = cancel();
    if (question === null) return;
    if (!draft.trim()) setDraft(question);
    setFocusInput((count) => count + 1);
  };
  const retry = () => {
    if (state.phase === "idle") return;
    research(state.question);
    thread.current?.focus();
  };
  const cite = (answer: ResearchResult, n: number) => {
    if (highlighted === n) { setHighlight(null); return; }
    setHighlight({ result: answer, n });
    sourceList.current?.querySelector(`[data-source-n="${n}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && state.phase === "loading") { event.preventDefault(); stop(); }
  };

  return (
    <section className="mxr-root st-root ph-no-capture" aria-label="Research" onKeyDown={onKeyDown}>
      <header className="mxr-header">
        <span className="mxr-title">Research</span>
        <span className="mxr-subtitle">Files, mail and connected knowledge</span>
        {presentation ? <span className="mxr-sample"><Pill title="Seeded demo answer, not from your data">Sample answer</Pill></span> : null}
      </header>
      <div className="mxr-body">
        <div className="mxr-main">
          <div className="mxr-thread" ref={thread} tabIndex={-1} role="region" aria-label="Research answer" aria-busy={state.phase === "loading"}>
            {state.phase === "idle" ? (
              <EmptyState icon={Search} title="Ask across your work"
                description="Research reads your files, mail and connected tools, then answers with a source for every claim." />
            ) : (
              <p className="mxr-question">{state.question}</p>
            )}
            {state.phase === "loading" ? <div className="mxr-skeleton" role="status" aria-label="Researching"><span /><span /><span /></div> : null}
            {result?.status === "answered" ? (
              <AnswerBlock result={result} presentation={presentation} highlighted={highlighted} onCite={(n) => cite(result, n)} />
            ) : null}
            <StatusLine state={state} onRetry={retry} onOpenSettings={onOpenSettings} />
          </div>
          <div className="mxr-composer matrix-chat-composer" data-studio-chat data-slot="shared-chat-surface">
            <ChatPromptInput value={draft} onChange={setDraft} onSubmit={submit} onAbort={stop} busy={state.phase === "loading"}
              maxLength={RESEARCH_LIMITS.questionChars} placeholder="Ask about your files, mail and tools"
              ariaLabel="Ask a research question" sendLabel="Research" focusRequestId={focusInput} />
          </div>
        </div>
        <SourcesPanel state={state} presentation={presentation} highlighted={highlighted} listRef={sourceList} />
      </div>
    </section>
  );
}
