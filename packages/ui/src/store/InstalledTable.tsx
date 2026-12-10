import { useMemo, useState } from "react";
import { ArrowDownUp, AppWindow, LayoutGrid, MoreHorizontal, ShieldCheck, Trash2 } from "lucide-react";
import type { StoreConnection, StoreInstalledApp } from "@matrix-os/contracts/store";
import { Menu, type MenuEntry } from "../studio/shell/Menu.js";
import { StoreAppIcon } from "./StoreParts.js";
import type { StorePort } from "./store-port.js";
import { installedIntegrationSummary, lastOpenedLabel, sortInstalledApps, type InstalledSort } from "./installed-table-model.js";
import { Button } from "../Button.js";

const SORT_LABEL: Record<InstalledSort, string> = { "last-opened": "last opened", name: "name" };

export interface InstalledTableProps {
  apps: readonly StoreInstalledApp[];
  computerName: string;
  port: Pick<StorePort, "iconUrl" | "openApp" | "showOnDesktop">;
  inventory: readonly StoreConnection[] | null | undefined;
  confirmingSlug: string | null;
  removing: Readonly<Record<string, true>>;
  onConfirm(slug: string | null): void;
  onUninstall(app: StoreInstalledApp): void;
  /** Opens the app's listing (its integrations and permissions). */
  onOpenListing?(listingId: string): void;
}

/** Figma 79.11 / R-MY-2: "Installed on <computer>" as a table, with Sort and a row menu. */
export function InstalledTable({ apps, computerName, port, inventory, confirmingSlug, removing, onConfirm, onUninstall, onOpenListing }: InstalledTableProps) {
  // A column (and its sort) shows only when this computer reports it for some app: never a column of dashes.
  const columns = { shared: apps.some(app => app.sharedWith !== undefined), opened: apps.some(app => app.lastOpenedAt !== undefined) };
  const [picked, setSort] = useState<InstalledSort>("last-opened");
  const sort: InstalledSort = columns.opened ? picked : "name";
  const sorted = useMemo(() => sortInstalledApps(apps, sort), [apps, sort]);
  const title = `Installed on ${computerName}`;
  return (
    <section className="mxst-installed-table" aria-labelledby="mxst-installed-title">
      <div className="mxst-installed-table__head">
        <h3 id="mxst-installed-title" className="mxst-section-title">{title}</h3>
        <Menu align="end" label="Sort" trigger={<Button variant="secondary" size="sm"><ArrowDownUp size={13} aria-hidden="true" />Sort: {SORT_LABEL[sort]}</Button>}
          sections={[{ id: "sort", items: [
            ...(columns.opened ? [{ id: "last-opened", label: "Last opened", onSelect: () => setSort("last-opened") }] : []),
            { id: "name", label: "Name", onSelect: () => setSort("name") },
          ] }]} />
      </div>
      <table className="mxst-table" aria-label={title}>
        <thead>
          <tr>
            <th scope="col">App</th><th scope="col">Integrations</th>
            {columns.shared ? <th scope="col" className="mxst-table__fold">Shared</th> : null}
            {columns.opened ? <th scope="col" className="mxst-table__fold">Last opened</th> : null}
            <th scope="col"><span className="mxst-sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(app => (
            <InstalledTableRow key={app.slug} app={app} computerName={computerName} columns={columns} port={port} inventory={inventory} confirming={confirmingSlug === app.slug}
              removing={Object.hasOwn(removing, app.slug)} onConfirm={onConfirm} onUninstall={onUninstall} onOpenListing={onOpenListing} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The row menu (79.11): what the host supports, then a separate destructive Uninstall section. */
function rowMenuSections(app: StoreInstalledApp, port: InstalledTableProps["port"], open: () => void, onConfirm: (slug: string | null) => void, onOpenListing?: (listingId: string) => void) {
  const entries: MenuEntry[] = [
    // The gateway refuses a quarantined app's documents, so Open is not offered.
    ...(app.quarantined ? [] : [{ id: "open", label: "Open", icon: AppWindow, onSelect: open }]),
    ...(port.showOnDesktop && !app.quarantined ? [{ id: "desktop", label: "Show on Desktop", icon: LayoutGrid, onSelect: () => {
      port.showOnDesktop!(app.launchPath).catch((error: unknown) => console.warn("[store] show on Desktop failed", error instanceof Error ? error.name : "UnknownError"));
    } }] : []),
    ...(onOpenListing ? [{ id: "listing", label: "Integrations and permissions", icon: ShieldCheck, onSelect: () => onOpenListing(app.listingId) }] : []),
  ];
  const uninstall: MenuEntry = { id: "uninstall", label: "Uninstall", icon: Trash2, destructive: true, onSelect: () => onConfirm(app.slug) };
  return [{ id: "app", items: entries }, { id: "danger", items: [uninstall] }].filter(section => section.items.length > 0);
}

function SharedCell({ app }: { app: StoreInstalledApp }) {
  if (app.sharedWith === undefined) return <>—</>;
  if (app.sharedWith.length === 0) return <span className="mxst-muted">Only you</span>;
  return <>{app.sharedWith.map(share => <span key={share.name} className="mxst-summary-chip" data-tone="info">{share.name}</span>)}</>;
}

function InstalledTableRow({ app, computerName, columns, port, inventory, confirming, removing, onConfirm, onUninstall, onOpenListing }: {
  app: StoreInstalledApp; computerName: string; columns: { shared: boolean; opened: boolean }; port: InstalledTableProps["port"]; inventory: InstalledTableProps["inventory"]; confirming: boolean; removing: boolean;
  onConfirm(slug: string | null): void; onUninstall(app: StoreInstalledApp): void; onOpenListing?(listingId: string): void;
}) {
  const summary = installedIntegrationSummary(app, inventory);
  const open = () => port.openApp(app.launchPath, app.name);
  // Codex r10 P1-1: the release's commit is undecided, so the computer may still take it back; nothing
  // runs it or removes it until then (the gateway answers busy for both).
  const pending = app.pendingPublication === true;
  return (
    <>
      <tr aria-busy={removing || undefined} data-quarantined={app.quarantined || undefined}>
        <th scope="row">
          <span className="mxst-table__app">
            <StoreAppIcon src={port.iconUrl(app.icon)} name={app.name} size={28} />
            <span className="mxst-installed__name"><strong>{app.name}</strong><span className="mxst-meta">{app.version} · {app.creator.name}</span></span>
          </span>
        </th>
        <td>
          {app.quarantined
            ? <span className="mxst-limited" role="note">Removed from the Matrix Store for safety · Your data is kept</span>
            : pending ? <span className="mxst-muted" role="status">Finishing the install · Opens once {computerName} confirms it</span>
            : <span className="mxst-summary-chip" data-tone={summary.tone}>{summary.label}</span>}
        </td>
        {columns.shared ? (
          <td className="mxst-table__fold"><SharedCell app={app} /></td>
        ) : null}
        {columns.opened ? <td className="mxst-muted mxst-table__fold">{lastOpenedLabel(app.lastOpenedAt)}</td> : null}
        <td className="mxst-table__actions">
          {removing ? <span className="mxst-muted" role="status">Removing…</span> : pending ? null : (
            <>
              {app.quarantined ? null : <Button variant="ghost" size="sm" aria-label={`Open ${app.name}`} onClick={open}>Open</Button>}
              <Menu align="end" label={`${app.name} actions`} sections={rowMenuSections(app, port, open, onConfirm, onOpenListing)}
                trigger={<Button variant="ghost" size="sm" aria-label={`More for ${app.name}`}><MoreHorizontal size={15} aria-hidden="true" /></Button>} />
            </>
          )}
        </td>
      </tr>
      {confirming && !removing ? (
        <tr className="mxst-table__confirm">
          <td colSpan={3 + Number(columns.shared) + Number(columns.opened)}>
            <span className="mxst-installed__confirm" role="group" aria-label={`Uninstall ${app.name}`}>
              <span className="mxst-muted">Move {app.name} to Trash? Its data stays in your Matrix database.</span>
              <Button variant="secondary" size="sm" onClick={() => onUninstall(app)}>Move to Trash</Button>
              <Button variant="ghost" size="sm" onClick={() => onConfirm(null)}>Cancel</Button>
            </span>
          </td>
        </tr>
      ) : null}
    </>
  );
}
