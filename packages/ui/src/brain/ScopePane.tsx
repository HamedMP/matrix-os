import { CalendarDays, CheckCircle2, Circle, FileText, Folder, LayoutGrid, Mail, MessageSquare, Terminal } from "lucide-react";
import type { BrainAskResult } from "@matrix-os/contracts/brain";

export interface ScopePaneProps {
  searched: BrainAskResult["scope"]["searched"] | null;
  result: BrainAskResult | null;
}

const sources = [
  { key: "note", label: "Notes", Icon: FileText },
  { key: "chat", label: "Chats", Icon: MessageSquare },
  { key: "mail", label: "Mail", Icon: Mail },
  { key: "terminal", label: "Terminals", Icon: Terminal },
  { key: "calendar", label: "Calendar", Icon: CalendarDays },
  { key: "file", label: "Files", Icon: Folder },
  { key: "app", label: "Apps", Icon: LayoutGrid },
] as const;

/** Coverage and where the supplied snippets went. Missing totals stay blank. */
export function ScopePane({ searched, result }: ScopePaneProps) {
  const dropped = result?.scope.droppedGoogle ?? 0;
  return (
    <aside className="mxb-ask__scope" aria-label="Searching">
      <h3 className="mxb-ask__label">Searching</h3>
      <ul className="mxb-ask__scope-list">
        {sources.map(({ key, label, Icon }) => {
          const count = searched?.[key];
          const Status = count === undefined ? Circle : CheckCircle2;
          return (
            <li key={key}>
              <Status size={14} className={count === undefined ? "mxb-ask__scope-off" : "mxb-ask__scope-on"} aria-hidden="true" />
              <Icon size={14} className="mxb-ask__scope-icon" aria-hidden="true" />
              <span>{label}</span>
              <span className="mxb-ask__scope-count" title={count === undefined ? "Count unavailable" : undefined}>{count === undefined ? "—" : count.toLocaleString()}</span>
            </li>
          );
        })}
      </ul>
      {result?.route && <p className="mxb-ask__fine">Answered with {result.route.label}. Only the numbered snippets were sent.</p>}
      {dropped > 0 && <p className="mxb-ask__fine">Mail sources aren't sent to this model ({dropped}).</p>}
      <p className="mxb-ask__fine">Every answer cites its sources.</p>
    </aside>
  );
}
