import { FileText } from "lucide-react";
import type { BrainAskSource } from "@matrix-os/contracts/brain";
import { formatAgo } from "./brain-format.js";

export interface CitationListProps {
  sources: readonly BrainAskSource[];
  /** Numbers the answer cited; cited sources are marked. */
  cited: readonly number[];
  nowMs: number;
  /** Opens the source note. */
  onOpenSource(source: BrainAskSource): void;
}

/** The numbered sources an answer can cite (A5 "Sources · N"). Every card opens its note. */
export function CitationList({ sources, cited, nowMs, onOpenSource }: CitationListProps) {
  if (sources.length === 0) return null;
  const citedSet = new Set(cited);
  return (
    <section className="mxb-ask__sources" aria-label="Sources">
      <h3 className="mxb-ask__label">Sources · {sources.length}</h3>
      <ol className="mxb-ask__grid">
        {sources.map((source) => (
          <li key={source.itemId}>
            <button type="button" className={`mxb-source${citedSet.has(source.n) ? " mxb-source--cited" : ""}`}
              disabled={!source.path} onClick={() => onOpenSource(source)}
              aria-label={`Source ${source.n}: ${source.title}`}>
              <span className="mxb-source__n">{source.n}</span>
              <FileText size={14} aria-hidden="true" className="mxb-source__icon" />
              <span className="mxb-source__text">
                <span className="mxb-source__title">{source.title}</span>
                <span className="mxb-source__meta">Note · edited {formatAgo(source.occurredAt, nowMs) || "recently"}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
