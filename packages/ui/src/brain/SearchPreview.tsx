import { FileText } from "lucide-react";
import type { BrainSearchResult } from "@matrix-os/contracts/brain";
import { formatAgo } from "./brain-format.js";
import { Highlighted } from "./highlight.js";

export interface SearchPreviewProps {
  result: BrainSearchResult | null;
  nowMs: number;
  onOpen(path: string): void;
  onOpenApp?: (slug: string, title: string) => void;
}

/** The selected hit: source, title, snippet, and the next step (open it). */
export function SearchPreview({ result, nowMs, onOpen, onOpenApp }: SearchPreviewProps) {
  if (!result) return <aside className="mxb-preview mxb-preview--empty" aria-label="Preview" />;
  return (
    <aside className="mxb-preview" aria-label="Preview">
      <div className="mxb-preview__source">
        <FileText size={14} aria-hidden="true" />
        <span>{result.source.label} on {result.source.computerName} · {formatAgo(result.occurredAt, nowMs)}</span>
      </div>
      <h3 className="mxb-preview__title">{result.title}</h3>
      {result.path && <p className="mxb-preview__path">{result.path}</p>}
      <p className="mxb-preview__snippet"><Highlighted snippet={result.snippet} /></p>
      {result.path && (
        <button type="button" className="mxb-button" onClick={() => onOpen(result.path!)}>Open note</button>
      )}
      {!result.path && result.appSlug && onOpenApp && (
        <button type="button" className="mxb-button" onClick={() => onOpenApp(result.appSlug!, result.source.label)}>Open in {result.source.label}</button>
      )}
    </aside>
  );
}
