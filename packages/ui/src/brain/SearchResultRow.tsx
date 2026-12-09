import { FileText } from "lucide-react";
import type { BrainSearchResult } from "@matrix-os/contracts/brain";
import { formatAgo, noteBreadcrumb } from "./brain-format.js";
import { Highlighted } from "./highlight.js";

const TYPE_LABEL: Record<BrainSearchResult["type"], string> = { note: "Note", chat: "Chat", file: "File", app: "App" };

export interface SearchResultRowProps {
  result: BrainSearchResult;
  selected: boolean;
  nowMs: number;
  onSelect(): void;
  onOpen(): void;
}

/** One search hit: where it lives, a highlighted snippet, its type and when. */
export function SearchResultRow({ result, selected, nowMs, onSelect, onOpen }: SearchResultRowProps) {
  const crumbs = result.path ? noteBreadcrumb(result.path) : [result.title];
  const where = crumbs.length > 1 ? `${crumbs.slice(0, -1).join(" / ")} / ` : "";
  return (
    <li className={`mxb-result${selected ? " mxb-result--selected" : ""}`}>
      <button
        type="button" className="mxb-result__button" aria-current={selected ? "true" : undefined}
        onClick={onSelect} onDoubleClick={onOpen} onFocus={onSelect}
      >
        <FileText size={15} className="mxb-result__icon" aria-hidden="true" />
        <span className="mxb-result__body">
          <span className="mxb-result__title">{where}{result.title}</span>
          <span className="mxb-result__snippet"><Highlighted snippet={result.snippet} /></span>
        </span>
        <span className="mxb-result__meta">{TYPE_LABEL[result.type]} · {formatAgo(result.occurredAt, nowMs)}</span>
      </button>
    </li>
  );
}
