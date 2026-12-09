import { useMemo, useState } from "react";
import { LayoutGrid, Sparkles } from "lucide-react";
import { Button } from "../../Button.js";
import { EmptyState } from "./EmptyState.js";

/** `detail`: the card's second line ("Built in", "Your app", "Connected"). */
export interface LauncherApp { name: string; path: string; iconUrl?: string; detail?: string }

/**
 * Figma 3b.8 Apps `3037:3129`: title with count, search and "Build an app", then one card per app
 * (48 px icon, name, detail). Apps open as Studio tabs (R25).
 */
export function AppsLauncherGrid({ apps, onOpen, onBuild }: { apps: readonly LauncherApp[]; onOpen: (app: LauncherApp) => void; onBuild?: () => void }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? apps.filter((app) => app.name.toLowerCase().includes(q)) : apps;
  }, [apps, query]);
  return (
    <div className="st-root st-apps">
      <div className="st-apps-header">
        <h1 className="st-apps-title">Apps</h1>
        <span className="st-apps-count">{apps.length}</span>
        <span className="st-apps-spacer" />
        <input className="st-input st-apps-search" type="search" aria-label="Search apps" placeholder="Search apps" value={query} onChange={(event) => setQuery(event.target.value)} />
        {onBuild ? <Button tone="studio" variant="primary" size="sm" onClick={onBuild}><Sparkles aria-hidden />Build an app</Button> : null}
      </div>
      {shown.length === 0 ? (
        <EmptyState icon={LayoutGrid} title={apps.length === 0 ? "No apps yet" : `No app matches “${query}”`} description={apps.length === 0 ? "Apps you install or build show up here." : "Try another name."} />
      ) : (
        <ul className="st-apps-grid" aria-label="Apps">
          {shown.map((app) => (
            <li key={app.path}>
              <button type="button" className="st-apps-tile" onClick={() => onOpen(app)}>
                {app.iconUrl ? <img src={app.iconUrl} alt="" width={48} height={48} /> : <span className="st-apps-fallback" aria-hidden>{app.name.slice(0, 1)}</span>}
                <span className="st-apps-tile-text">
                  <span className="st-apps-tile-name">{app.name}</span>
                  {app.detail ? <span className="st-apps-tile-detail">{app.detail}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
