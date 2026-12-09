import { useCallback } from "react";
import { Bell, ChartColumn, House, LayoutGrid, ListChecks, RefreshCw, type LucideIcon } from "lucide-react";
import type { SimpleModeClient } from "@matrix-os/contracts/simple-mode";
import { useSimpleData } from "./use-simple-data.js";

export type SimplePage = "home" | "tasks" | "automations" | "approvals" | "results" | "apps";

const PAGES: { id: SimplePage; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "Home", icon: House },
  { id: "tasks", label: "Tasks", icon: ListChecks },
  { id: "automations", label: "Automations", icon: RefreshCw },
  { id: "approvals", label: "Approvals", icon: Bell },
  { id: "results", label: "Results", icon: ChartColumn },
  { id: "apps", label: "Apps", icon: LayoutGrid },
];

/**
 * Figma 31.1 left: organization header and the Simple nav. The "Simple mode · Switch to Studio"
 * footer belongs to the shell (WS-3 RailPaneHost), so it is not rendered here.
 */
export function SimpleSidebar({ client, active, onOpen }: { client: SimpleModeClient; active: SimplePage | null; onOpen: (page: SimplePage) => void }) {
  const org = useSimpleData(useCallback((signal: AbortSignal) => client.org(signal), [client]));
  const counts = useSimpleData(useCallback((signal: AbortSignal) => client.counts(signal), [client]));
  const count = (page: SimplePage) => {
    if (counts.kind !== "ready") return null;
    const value = page === "approvals" ? counts.data.approvals : page === "tasks" ? counts.data.tasks : 0;
    return value > 0 ? value : null;
  };
  return (
    <div className="sm-sidebar">
      {org.kind === "ready" ? (
        <div className="sm-org">
          <span className="sm-org-mark" aria-hidden="true">{org.data.initials}</span>
          <span className="sm-org-text">
            <strong>{org.data.name}</strong>
            <span>{org.data.team} · {org.data.person}</span>
          </span>
        </div>
      ) : <div className="sm-org" aria-busy={org.kind === "loading"} />}
      <nav aria-label="Simple mode">
        <ul className="sm-nav">
          {PAGES.map(({ id, label, icon: Icon }) => {
            const n = count(id);
            return (
              <li key={id}>
                <button type="button" className="sm-nav-item" aria-current={active === id ? "page" : undefined} onClick={() => onOpen(id)}>
                  <Icon aria-hidden strokeWidth={1.75} />
                  <span className="sm-nav-label">{label}</span>
                  {n !== null ? <span className="sm-nav-count">{n}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
