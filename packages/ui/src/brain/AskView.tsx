import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Brain, Monitor, Sparkles } from "lucide-react";
import { BRAIN_ASK_QUESTION_MAX, type BrainAskResult, type BrainAskSource } from "@matrix-os/contracts/brain";
import { Button } from "../Button.js";
import { useCopy } from "../share/use-copy.js";
import type { BrainClient } from "./brain-client.js";
import { CitationList } from "./CitationList.js";
import { ScopePane } from "./ScopePane.js";
import { useBrainAsk, type BrainAskScope, type BrainAskTurn } from "./use-brain-ask.js";
import { useDelayedFlag } from "./use-delayed-flag.js";

export interface AskViewProps {
  client: Pick<BrainClient, "ask" | "askSources">;
  /** A question to ask on open (from Search "Ask instead", capture ⌘⏎ or "Ask about this note"). */
  initialQuestion?: string;
  scope?: BrainAskScope;
  nowMs: number;
  computerName?: string;
  toolbarActions?: ReactNode;
  onOpenNote(path: string): void;
  /** Opens the app that holds a cited app row (Subscriptions, People, …); omitted, app rows don't open. */
  onOpenApp?: (slug: string, title: string) => void;
  onSearch(query: string): void;
}

/** Renders `[n]` markers as citation chips that open their source; other text stays text. */
export function AnswerText({ answer, sources, cited, onOpenSource }: {
  answer: string; sources: readonly BrainAskSource[]; cited: readonly number[]; onOpenSource(source: BrainAskSource): void;
}) {
  const byNumber = new Map(sources.map((entry) => [entry.n, entry]));
  const citedSet = new Set(cited);
  const parts: ReactNode[] = [];
  let last = 0;
  // Keep short citation runs and their punctuation together when the answer wraps.
  for (const group of answer.matchAll(/((?:\[\d{1,3}\]){1,4})([.,;:!?…’”)}]{1,4})?/g)) {
    const citations = Array.from(group[1]!.matchAll(/\[(\d{1,3})\]/g), (match) => {
      const n = Number(match[1]);
      const source = byNumber.get(n);
      if (!source || !citedSet.has(n)) return match[0];
      return <button key={`${match.index}-${n}`} type="button" className="mxb-cite" title={source.title}
        aria-label={`Open source ${n}: ${source.title}`} onClick={() => onOpenSource(source)}>[{n}]</button>;
    });
    if (citations.every((citation) => typeof citation === "string")) continue;
    parts.push(answer.slice(last, group.index));
    parts.push(<span key={group.index} className="mxb-cite-run">{citations}{group[2]}</span>);
    last = group.index! + group[0].length;
  }
  parts.push(answer.slice(last));
  return <p className="mxb-ask__answer">{parts}</p>;
}

function StatusLine({ result, onRetry, onSearch }: { result: BrainAskResult; onRetry(): void; onSearch(): void }) {
  switch (result.status) {
    case "answered": return null;
    case "no_sources": return <p className="mxb-ask__status">Nothing in your brain matches. <button type="button" className="mxb-link" onClick={onSearch}>Search instead</button></p>;
    case "ungrounded": return <p className="mxb-ask__status">Couldn't ground an answer in your sources. Here are the closest matches.</p>;
    case "no_route": return <p className="mxb-ask__status">Answering needs an AI route. Add a model in Settings → Agents & providers; your matches are below.</p>;
    case "timed_out": return <p className="mxb-ask__status mxb-ask__status--warn">Answer timed out · <button type="button" className="mxb-link" onClick={onRetry}>Retry</button></p>;
    case "failed": return <p className="mxb-ask__status mxb-ask__status--warn">Couldn't answer right now · <button type="button" className="mxb-link" onClick={onRetry}>Retry</button></p>;
    default: {
      const unreachable: never = result.status;
      return unreachable;
    }
  }
}

function Turn({ turn, nowMs, onOpenSource, canOpenApps, onRetry, onSearch }: { turn: BrainAskTurn; nowMs: number; onOpenSource(source: BrainAskSource): void; canOpenApps: boolean; onRetry(): void; onSearch(): void }) {
  const waiting = turn.phase !== "done";
  const showSkeleton = useDelayedFlag(waiting);
  const result = turn.result;
  const sources = turn.sources ?? [];
  const total = Object.values(turn.searched ?? {}).reduce((sum, count) => sum + count, 0);
  const unit = turn.searched && Object.keys(turn.searched).length === 1 && "note" in turn.searched ? "note" : "item";
  const meta = turn.searched === null ? (waiting ? "searching…" : "") : `searched ${total.toLocaleString()} ${unit}${total === 1 ? "" : "s"}${result ? ` · ${(result.durationMs / 1000).toFixed(1)} s` : ""}`;
  const answer = result?.status === "answered" ? result.answer : null;
  const clipboard = useCopy();
  return (
    <article className="mxb-ask__turn" aria-busy={waiting}>
      <p className="mxb-ask__question">{turn.question}</p>
      <div className="mxb-ask__by"><span className="mxb-ask__mark" aria-hidden="true"><Sparkles size={12} /></span> <strong>Matrix</strong> <span className="mxb-ask__meta">{meta}</span></div>
      {turn.error && <p className="mxb-ask__status mxb-ask__status--warn" role="alert">{turn.error} · <button type="button" className="mxb-link" onClick={onRetry}>Retry</button></p>}
      {result?.status === "answered" && result.answer && (
        <AnswerText answer={result.answer} sources={result.sources} cited={result.cited} onOpenSource={onOpenSource} />
      )}
      {result && <StatusLine result={result} onRetry={onRetry} onSearch={onSearch} />}
      {waiting && showSkeleton && <div className="mxb-skeleton" aria-label="Answering" />}
      <CitationList sources={sources} cited={result?.cited ?? []} nowMs={nowMs} onOpenSource={onOpenSource} canOpenApps={canOpenApps} />
      {answer && (
        <div className="mxb-ask__actions">
          <Button tone="studio" variant="ghost" size="sm" aria-label="Copy answer" onClick={() => clipboard.copy(answer, answer)}>
            <span aria-live="polite">{clipboard.label(answer, "Copy")}</span>
          </Button>
        </div>
      )}
    </article>
  );
}

/** Ask your brain (A5): sources render as soon as retrieval returns, then the cited answer. */
const ALL_SCOPE: BrainAskScope = { kind: "all" };

function scopeFromKey(key: string): BrainAskScope {
  return key ? { kind: "note", path: key } : ALL_SCOPE;
}

export function AskView({ client, initialQuestion, scope: scopeProp, nowMs, computerName, toolbarActions, onOpenNote, onOpenApp, onSearch }: AskViewProps) {
  const openSource = (source: BrainAskSource) => {
    if (source.path) onOpenNote(source.path);
    else if (source.appSlug && onOpenApp) onOpenApp(source.appSlug, source.appLabel ?? source.title);
  };
  const { turn, ask } = useBrainAsk(client);
  const [draft, setDraft] = useState("");
  // A string key keeps the effect from re-asking when the caller passes a new but equal scope object.
  const scopeKey = scopeProp?.kind === "note" ? scopeProp.path : "";
  const scope = scopeFromKey(scopeKey);
  useEffect(() => { if (initialQuestion) ask(initialQuestion, scopeFromKey(scopeKey)); }, [ask, initialQuestion, scopeKey]);

  const submit = () => {
    if (!draft.trim()) return;
    ask(draft, scope);
    setDraft("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); }
  };
  const scopeLabel = scope.kind === "note" ? `About ${scope.path.replace(/\.md$/i, "")} and linked notes` : "My brain";
  return (
    <section className="mxb-ask" aria-label="Ask your brain">
      <header className="mxb-ask__bar">
        <span className="mxb-header__title">Ask your brain</span>
        <span className="mxb-header__where">Answers only from your sources</span>
        {toolbarActions && <><span className="mxb-note__spacer" />{toolbarActions}</>}
      </header>
      <div className="mxb-ask__body">
        <div className="mxb-ask__thread">
          {turn ? (
            <Turn turn={turn} nowMs={nowMs} onOpenSource={openSource} canOpenApps={Boolean(onOpenApp)} onRetry={() => ask(turn.question, turn.scope)} onSearch={() => onSearch(turn.question)} />
          ) : (
            <p className="mxb-search__note">Ask a question. Every answer cites the notes it came from.</p>
          )}
          <div className="mxb-ask__compose-area">
            <div className="mxb-ask__composer">
              <textarea className="mxb-ask__input" rows={2} value={draft} maxLength={BRAIN_ASK_QUESTION_MAX} placeholder="Ask your brain anything"
                aria-label="Ask your brain" onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
              <button type="button" className="mxb-icon-button mxb-ask__send" aria-label="Ask" disabled={!draft.trim()} onClick={submit}>
                <ArrowUp size={15} aria-hidden="true" />
              </button>
            </div>
            <footer className="mxb-ask__compose-scope">
              <span><Brain size={12} aria-hidden="true" /> {scopeLabel}</span>
              {computerName && <span><Monitor size={12} aria-hidden="true" /> {computerName}</span>}
            </footer>
          </div>
        </div>
        <ScopePane searched={turn?.searched ?? null} result={turn?.result ?? null} />
      </div>
    </section>
  );
}
