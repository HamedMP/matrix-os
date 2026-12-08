import { useMemo, useState } from "react";
import { LayoutGrid } from "lucide-react";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { EmptyState } from "./EmptyState.js";

export interface LauncherApp { name: string; path: string; iconUrl?: string }

/** Figma 3b.8 Apps `3037:3129`: apps open as Studio tabs (R25). */
export function AppsLauncherGrid({ apps, onOpen }: { apps: readonly LauncherApp[]; onOpen: (app: LauncherApp) => void }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? apps.filter((app) => app.name.toLowerCase().includes(q)) : apps;
  }, [apps, query]);
  return (
    <div className="st-root st-apps">
      <div style={{ maxWidth: 360 }}><SidebarSearch value={query} onChange={setQuery} placeholder="Search apps" shortcut="" /></div>
      {shown.length === 0 ? (
        <EmptyState icon={LayoutGrid} title={apps.length === 0 ? "No apps yet" : `No app matches “${query}”`} description={apps.length === 0 ? "Apps you install or build show up here." : "Try another name."} />
      ) : (
        <ul className="st-apps-grid" aria-label="Apps">
          {shown.map((app) => (
            <li key={app.path}>
              <button type="button" className="st-apps-tile" onClick={() => onOpen(app)}>
                {app.iconUrl ? <img src={app.iconUrl} alt="" width={48} height={48} /> : <span className="st-apps-fallback" aria-hidden>{app.name.slice(0, 1)}</span>}
                <span>{app.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
