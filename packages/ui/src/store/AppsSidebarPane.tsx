import { useMemo, useState, type ComponentType, type KeyboardEvent } from "react";
import { LayoutGrid, Plus } from "lucide-react";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";
import { SidebarItem } from "../studio/shell/SidebarRows.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { registerSidebarPane, sidebarPanes } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { Button } from "../Button.js";
import { openMatrixStore, STORE_STUDIO_FLAG } from "./studio-registrations.js";

export interface AppsPaneApp {
  id: string;
  name: string;
  iconUrl: string;
  path: string;
  /** One meta word: a version, "Draft". */
  detail?: string;
}

export type AppsPaneList =
  | { status: "loading" }
  | { status: "error"; retry(): void }
  | { status: "ready"; items: readonly AppsPaneApp[] };

/** Each host maps its own app list (Web launcher apps, Electron apps query) into this shape. */
export interface AppsPaneSource {
  /** A React hook: called while the pane renders. */
  useApps(): AppsPaneList;
  openApp(app: AppsPaneApp): void;
  /** "New app · opens the agent"; absent = no row. */
  newApp?(): void;
}

const MAX_ROWS = 200;

function activate(handler: () => void) {
  return {
    onClick: handler,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      handler();
    },
  };
}

/**
 * Figma 79.1 left column: the Studio Apps sidebar. Search apps, New app, Matrix Store and the
 * computer's apps. Recently used, Org apps and Shared with me join when their owners supply them.
 */
export function AppsSidebarPane({ source, onOpenStore }: { source: AppsPaneSource; onOpenStore(): void }) {
  const list = source.useApps();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const items = list.status === "ready" ? list.items : null;
  const mine = useMemo(() => (items ?? []).filter(app => !needle || app.name.toLowerCase().includes(needle)).slice(0, MAX_ROWS), [items, needle]);
  return (
    <div className="st-sidebar mxst-apps-pane">
      <div className="st-sidebar-top">
        <SidebarSearch value={search} onChange={setSearch} placeholder="Search apps" />
      </div>
      <div className="st-sidebar-bottom mxst-apps-pane__body" role="tree" aria-label="Apps">
        {source.newApp ? (
          <SidebarItem label="New app" meta="opens the agent" focused lead={<Plus aria-hidden strokeWidth={1.75} />} {...activate(() => source.newApp?.())} />
        ) : null}
        <SidebarItem label="Matrix Store" meta="browse and install" focused lead={<LayoutGrid aria-hidden strokeWidth={1.75} />} {...activate(onOpenStore)} />
        <div role="group" aria-label="Mine">
          <SectionHeader label="Mine" count={items ? items.length : undefined} />
          {list.status === "error" ? (
            <p className="mxst-apps-pane__note" role="alert">
              Your apps couldn&apos;t load.{" "}
              <Button variant="ghost" size="sm" onClick={list.retry}>Try again</Button>
            </p>
          ) : list.status === "loading" ? (
            <p className="mxst-apps-pane__note" aria-busy="true">Loading apps…</p>
          ) : mine.length === 0 ? (
            <p className="mxst-apps-pane__note">{needle ? `No apps match “${search.trim()}”` : "No apps on this computer yet."}</p>
          ) : mine.map(app => (
            <SidebarItem key={app.id} focused label={app.name} meta={app.detail}
              lead={app.iconUrl ? <img className="mxst-apps-pane__icon" src={app.iconUrl} alt="" /> : <span className="mxst-apps-pane__icon" aria-hidden="true">{app.name.slice(0, 1)}</span>}
              {...activate(() => source.openApp(app))} />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Registers the Apps pane on the Apps rail (both hosts call railPane.select("apps") on a rail click),
 * behind the Store flag. Idempotent for HMR: a second call returns a no-op.
 */
export function registerStoreAppsPane(host: StudioHost, source: AppsPaneSource): () => void {
  if (sidebarPanes.get("apps")) return () => undefined;
  const component: ComponentType = () => <AppsSidebarPane source={source} onOpenStore={() => openMatrixStore(host)} />;
  return registerSidebarPane({ id: "apps", railId: "apps", title: "Apps", flag: STORE_STUDIO_FLAG, component });
}
