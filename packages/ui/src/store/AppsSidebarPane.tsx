import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { AppOrigin } from "@matrix-os/contracts/store";
import { Plus } from "lucide-react";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";
import { SidebarItem } from "../studio/shell/SidebarRows.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { Button } from "../Button.js";

export interface AppsPaneApp {
  id: string;
  name: string;
  iconUrl: string;
  path: string;
  /** One meta word on the right: a version, "Draft", "2m" (Recently used), the owner's name (Shared). */
  detail?: string;
  /** Org apps: the member's role on the app; Admin shows as a pill (Figma 3b.8). */
  role?: AppsPaneRole;
  /**
   * Where the app came from (`GET /api/apps` origin): only "owner" apps are Mine; Matrix's own and Store
   * installs can be Recently used, never Mine (Figma 3b.8, Codex r10 P2-5). Absent counts as the owner's.
   */
  origin?: AppOrigin;
}

export type AppsPaneRole = "admin" | "editor" | "member" | "viewer";
const ROLE_LABEL: Record<AppsPaneRole, string> = { admin: "Admin", editor: "Editor", member: "Member", viewer: "Viewer" };

/** Org apps, one group per org team ("Finance", "Ops"). */
export interface AppsPaneGroup { name: string; items: readonly AppsPaneApp[] }
export type AppsPaneGroups =
  | { status: "loading" }
  | { status: "error"; retry(): void }
  | { status: "ready"; groups: readonly AppsPaneGroup[] };

export type AppsPaneList =
  | { status: "loading" }
  | { status: "error"; retry(): void }
  | { status: "ready"; items: readonly AppsPaneApp[] };

/** Each host maps its own app list (Web launcher apps, Electron apps query) into this shape. */
export interface AppsPaneSource {
  /** A React hook: called while the pane renders. */
  useApps(): AppsPaneList;
  /** A React hook: whether the Matrix Store tab is the active tab (its row shows selected). */
  useStoreOpen(): boolean;
  openApp(app: AppsPaneApp): void;
  /** "New app · opens the agent"; absent = no row. */
  newApp?(): void;
  /**
   * Optional React hooks for the other Figma 3b.8 sections. A host supplies one only when it has
   * that data; a section shows only with apps in it (never placeholder rows).
   */
  useRecent?(): AppsPaneList;
  useOrgApps?(): AppsPaneGroups;
  useShared?(): AppsPaneList;
}

const MAX_ROWS = 200;

const MOVES: Readonly<Record<string, (index: number, last: number) => number>> = {
  ArrowDown: (index, last) => Math.min(last, index + 1),
  ArrowUp: index => Math.max(0, index - 1),
  Home: () => 0,
  End: (_, last) => last,
};

/**
 * One tab stop for the tree (roving tabindex, like SidebarTree): arrows, Home and End move focus,
 * Enter and Space activate.
 */
function useRovingRows(count: number) {
  const tree = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState(0);
  const focus = Math.min(picked, Math.max(0, count - 1));
  const row = (index: number, handler: () => void) => ({
    focused: index === focus,
    onClick: () => { setPicked(index); handler(); },
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handler(); return; }
      const move = MOVES[event.key];
      if (!move) return;
      event.preventDefault();
      const next = move(index, count - 1);
      setPicked(next);
      tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[next]?.focus();
    },
  });
  return { tree, row };
}

/** The Matrix Store's glyph (Figma 3b.8 Store row): four coloured tiles, not the generic grid. */
function StoreGlyph() {
  return (
    <svg className="mxst-store-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="1" width="6.2" height="6.2" rx="1.6" fill="#ef4444" />
      <rect x="8.8" y="1" width="6.2" height="6.2" rx="1.6" fill="#f59e0b" />
      <rect x="1" y="8.8" width="6.2" height="6.2" rx="1.6" fill="#22c55e" />
      <rect x="8.8" y="8.8" width="6.2" height="6.2" rx="1.6" fill="#3b82f6" />
    </svg>
  );
}

const readyItems = (list: AppsPaneList | undefined) => (list?.status === "ready" ? list.items : []);
const matching = (items: readonly AppsPaneApp[], needle: string) => items.filter(app => !needle || app.name.toLowerCase().includes(needle)).slice(0, MAX_ROWS);

type Row = ReturnType<typeof useRovingRows>["row"];

function AppRow({ app, index, row, onOpen }: { app: AppsPaneApp; index: number; row: Row; onOpen(app: AppsPaneApp): void }) {
  const role = app.role ? ROLE_LABEL[app.role] : undefined;
  return (
    <SidebarItem label={app.name} meta={app.role === "admin" ? undefined : role ?? app.detail}
      pill={app.role === "admin" ? <span className="mxst-apps-pane__pill">{role}</span> : undefined}
      lead={app.iconUrl ? <img className="mxst-apps-pane__icon" src={app.iconUrl} alt="" /> : <span className="mxst-apps-pane__icon" aria-hidden="true">{app.name.slice(0, 1)}</span>}
      {...row(index, () => onOpen(app))} />
  );
}

/** A section of app rows starting at `first` in the tree's row order; nothing when it has no rows. */
function AppSection({ label, apps, first, row, onOpen }: { label: string; apps: readonly AppsPaneApp[]; first: number; row: Row; onOpen(app: AppsPaneApp): void }) {
  if (apps.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="mxst-apps-pane__group">
      <SectionHeader label={label} />
      {apps.map((app, i) => <AppRow key={app.id} app={app} index={first + i} row={row} onOpen={onOpen} />)}
    </div>
  );
}

/** Mine: the owner's own apps, with its loading, error and empty states (always shown). */
function MineSection({ list, owned, mine, search, first, row, onOpen }: {
  list: AppsPaneList; owned: number; mine: readonly AppsPaneApp[]; search: string; first: number; row: Row; onOpen(app: AppsPaneApp): void;
}) {
  const needle = search.trim();
  let body;
  if (list.status === "error") {
    body = (
      <p className="mxst-apps-pane__note" role="alert">
        Your apps couldn&apos;t load.{" "}
        <Button variant="ghost" size="sm" onClick={list.retry}>Try again</Button>
      </p>
    );
  } else if (list.status === "loading") {
    body = <p className="mxst-apps-pane__note" aria-busy="true">Loading apps…</p>;
  } else if (mine.length === 0) {
    body = <p className="mxst-apps-pane__note">{needle && owned > 0 ? `No apps match “${needle}”` : "Apps you make show up here."}</p>;
  } else {
    body = mine.map((app, i) => <AppRow key={app.id} app={app} index={first + i} row={row} onOpen={onOpen} />);
  }
  return (
    <div role="group" aria-label="Mine" className="mxst-apps-pane__group">
      <SectionHeader label="Mine" />
      {body}
    </div>
  );
}

/** Org apps, grouped by the org's teams; `first` is the tree index of the first row. Nothing when empty. */
function OrgSection({ groups, first, row, onOpen }: { groups: readonly AppsPaneGroup[]; first: number; row: Row; onOpen(app: AppsPaneApp): void }) {
  if (groups.length === 0) return null;
  let next = first;
  return (
    <div role="group" aria-label="Org apps" className="mxst-apps-pane__group">
      <SectionHeader label="Org apps" />
      {groups.map(group => {
        const start = next;
        next += group.items.length;
        return (
          <div key={group.name} role="group" aria-label={group.name}>
            <span className="mxst-apps-pane__team" aria-hidden="true">{group.name}</span>
            {group.items.map((app, i) => <AppRow key={app.id} app={app} index={start + i} row={row} onOpen={onOpen} />)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Figma 3b.8 / 79.1 left column: the Studio Apps sidebar. Search apps, New app, Matrix Store, then
 * Recently used, Mine, Org apps (by org team) and Shared with me. Only Mine always shows (with its
 * loading, error and empty states); the others appear when the host supplies apps for them.
 */
export function AppsSidebarPane({ source, onOpenStore }: { source: AppsPaneSource; onOpenStore?(): void }) {
  const list = source.useApps();
  const storeOpen = source.useStoreOpen();
  const recentList = source.useRecent?.();
  const orgList = source.useOrgApps?.();
  const sharedList = source.useShared?.();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const items = list.status === "ready" ? list.items : null;
  const owned = useMemo(() => (items ?? []).filter(app => (app.origin ?? "owner") === "owner"), [items]);
  const mine = useMemo(() => matching(owned, needle), [owned, needle]);
  const recent = useMemo(() => matching(readyItems(recentList), needle), [recentList, needle]);
  const shared = useMemo(() => matching(readyItems(sharedList), needle), [sharedList, needle]);
  const orgGroups = useMemo(() => (orgList?.status === "ready" ? orgList.groups : [])
    .map(group => ({ name: group.name, items: matching(group.items, needle) })).filter(group => group.items.length > 0), [orgList, needle]);
  // Row order for the keyboard: New app, Matrix Store, Recently used, Mine, Org apps, Shared with me.
  const lead = Number(!!source.newApp) + Number(!!onOpenStore);
  const mineFirst = lead + recent.length;
  const orgFirst = mineFirst + (list.status === "ready" ? mine.length : 0);
  const sharedFirst = orgFirst + orgGroups.reduce((n, group) => n + group.items.length, 0);
  const { tree, row } = useRovingRows(sharedFirst + shared.length);
  const open = (app: AppsPaneApp) => source.openApp(app);
  return (
    <div className="st-sidebar mxst-apps-pane ph-no-capture">
      <div className="st-sidebar-top">
        <SidebarSearch value={search} onChange={setSearch} placeholder="Search apps" />
      </div>
      <div className="st-sidebar-bottom mxst-apps-pane__body" role="tree" aria-label="Apps" ref={tree}>
        {source.newApp ? (
          <SidebarItem label="New app" meta="opens the agent" lead={<Plus aria-hidden strokeWidth={1.75} />} {...row(0, () => source.newApp?.())} />
        ) : null}
        {onOpenStore && <SidebarItem label="Matrix Store" meta="browse and install" selected={storeOpen} lead={<StoreGlyph />} {...row(lead - 1, onOpenStore)} />}
        <AppSection label="Recently used" apps={recent} first={lead} row={row} onOpen={open} />
        <MineSection list={list} owned={owned.length} mine={mine} search={search} first={mineFirst} row={row} onOpen={open} />
        <OrgSection groups={orgGroups} first={orgFirst} row={row} onOpen={open} />
        <AppSection label="Shared with me" apps={shared} first={sharedFirst} row={row} onOpen={open} />
      </div>
    </div>
  );
}
