import { CheckCircle2, Circle } from "lucide-react";
import type { BrainAskResult } from "@matrix-os/contracts/brain";

export interface ScopePaneProps {
  searched: number | null;
  result: BrainAskResult | null;
  scopeLabel: string;
}

/** What Ask searched and where the snippets went (A5 right pane). Counts are the true ones. */
export function ScopePane({ searched, result, scopeLabel }: ScopePaneProps) {
  const dropped = result?.scope.droppedGoogle ?? 0;
  return (
    <aside className="mxb-ask__scope" aria-label="Searching">
      <h3 className="mxb-ask__label">Searching</h3>
      <ul className="mxb-ask__scope-list">
        <li><CheckCircle2 size={15} aria-hidden="true" /> <span>Notes</span><span className="mxb-tree__count">{searched ?? "…"}</span></li>
        <li className="mxb-ask__scope-off"><Circle size={15} aria-hidden="true" /> <span>Chats, mail and files</span><span className="mxb-tree__count">not yet</span></li>
      </ul>
      <p className="mxb-ask__fine">{scopeLabel}</p>
      {result?.route && <p className="mxb-ask__fine">Answered with {result.route.label}. Only the numbered snippets were sent.</p>}
      {dropped > 0 && <p className="mxb-ask__fine">Mail sources aren't sent to this model ({dropped}).</p>}
      <p className="mxb-ask__fine">Answers cite every source. If nothing matches, Matrix says so.</p>
    </aside>
  );
}
