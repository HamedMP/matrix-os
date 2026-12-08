import { useCallback, useEffect, useState } from "react";
import { STORE_UNDO_MS, deriveStoreIntegrationStates, storeErrorCopy, type StoreConnection, type StoreInstalledApp, type StoreInstalledPage, type StoreUninstallResult } from "@matrix-os/contracts/store";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort, type StoreUpdate } from "./store-port.js";
import { useStoreLoad, type Loadable } from "./use-store-data.js";
import { UpdatesPanel } from "./UpdatesPanel.js";
import { Button } from "../Button.js";

type RowState = { slug: string; kind: "confirm" } | null;
/** One offer per removal, keyed by its Trash entry, so overlapping removals each keep their own Undo. */
type Undo = { id: string; app: StoreInstalledApp; result: StoreUninstallResult; status: "idle" | "restoring" | "failed" };
const MAX_UNDO_OFFERS = 5;

function codeOf(error: unknown): string {
  return error instanceof StoreRequestError ? error.code : "unknown";
}

function InstalledRow({ app, port, inventory, row, removing, setRow, onUninstall }: {
  app: StoreInstalledApp; port: Pick<StorePort, "iconUrl" | "openApp">; inventory: readonly StoreConnection[] | null | undefined;
  row: RowState; removing: boolean; setRow(row: RowState): void; onUninstall(app: StoreInstalledApp): void;
}) {
  const readiness = deriveStoreIntegrationStates(app.worksWith, inventory ?? null);
  const states = app.worksWith.map((service, i) => app.integrationGrants?.some(grant => grant.id === service.id && !grant.granted)
    ? "not_granted" : readiness[i]?.state ?? "unknown");
  const limited = app.worksWith.filter((service, i) => !service.optional
    && (states[i] === "not_granted" || (inventory && states[i] !== "connected"))).map(service => service.name);
  const confirming = !removing && row?.slug === app.slug;
  return (
    <li className="mxs-installed" aria-busy={removing}>
      <StoreAppIcon src={port.iconUrl(app.icon)} name={app.name} size={36} />
      <span className="mxs-installed__name"><strong>{app.name}</strong><span className="mxs-meta">v{app.version} · {app.creator.name}</span></span>
      <span className="mxs-installed__chips">
        {app.worksWith.map((service, i) => <StoreIntegrationChip key={service.id} service={service} state={states[i] ?? "unknown"} />)}
        {app.quarantined ? <span className="mxs-limited" role="note">Removed from the Matrix Store for safety · Your data is kept</span>
          : limited.length > 0 ? <span className="mxs-limited" title={`Requires access to ${limited.join(", ")}`}>Limited</span> : null}
      </span>
      {removing ? <span className="mxs-muted" role="status">Removing…</span>
        : confirming ? (
          <span className="mxs-installed__confirm" role="group" aria-label={`Uninstall ${app.name}`}>
            <span className="mxs-muted">Move to Trash? Its data stays in your Matrix database.</span>
            <Button variant="secondary" size="sm" onClick={() => onUninstall(app)}>Move to Trash</Button>
            <Button variant="ghost" size="sm" onClick={() => setRow(null)}>Cancel</Button>
          </span>
        ) : (
          <span className="mxs-installed__actions">
            {/* The gateway refuses a quarantined app's documents, so Open is not offered. */}
            {app.quarantined ? null : <Button variant="secondary" size="sm" aria-label={`Open ${app.name}`} onClick={() => port.openApp(app.launchPath, app.name)}>Open</Button>}
            <Button variant="ghost" size="sm" aria-label={`Uninstall ${app.name}`} onClick={() => setRow({ slug: app.slug, kind: "confirm" })}>Uninstall</Button>
          </span>
        )}
    </li>
  );
}

/** R-MY-1..4: installed Store apps on this computer, Open, and uninstall with a 5 s Undo. */
/** `refresh` changes when an install finishes elsewhere: the lists reload in place (an Undo offer stays). */
export function MyApps({ client, port, inventory, refresh = 0, onBrowse, onChanged }: {
  client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp">; inventory: readonly StoreConnection[] | null | undefined;
  refresh?: number; onBrowse(): void; onChanged(): void;
}) {
  const [state, reload] = useStoreLoad(`installed:${refresh}`, signal => client.installed(signal));
  const [updates, reloadUpdates] = useStoreLoad(`updates:${refresh}`, signal => client.updates(signal));
  const updateItems = updates.status === "ready" ? updates.value : [];
  const [row, setRow] = useState<RowState>(null);
  const [removing, setRemoving] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [undos, setUndos] = useState<Undo[]>([]);
  // Every update names its own offer, so a settling restore never touches a newer one.
  const setOffer = (id: string, next: Undo | null) => setUndos(list => next ? list.map(u => (u.id === id ? next : u)) : list.filter(u => u.id !== id));
  // Stable, so a re-render never restarts an offer's 5 s timer.
  const expire = useCallback((id: string) => setUndos(list => list.filter(u => u.id !== id)), []);

  // Never clear the row before the server confirms: it shows "Removing…" until then.
  const uninstall = (app: StoreInstalledApp) => {
    setRow(current => (current?.slug === app.slug ? null : current));
    setRemoving(list => (list.includes(app.slug) ? list : [...list, app.slug]));
    setError(null);
    const done = () => setRemoving(list => list.filter(slug => slug !== app.slug));
    client.uninstall(app.slug).then(
      result => {
        done();
        const offer: Undo = { id: result.undo.entryId, app, result, status: "idle" };
        setUndos(list => [...list.filter(u => u.id !== offer.id), offer].slice(-MAX_UNDO_OFFERS));
        reload(); reloadUpdates(); onChanged();
      },
      (failure: unknown) => { done(); setError(storeErrorCopy(codeOf(failure))); },
    );
  };
  const restore = (current: Undo) => {
    setOffer(current.id, { ...current, status: "restoring" });
    client.restore(current.app.slug, { trashPath: current.result.undo.trashPath, entryId: current.result.undo.entryId }).then(
      () => { setOffer(current.id, null); reload(); reloadUpdates(); onChanged(); },
      () => setOffer(current.id, { ...current, status: "failed" }),
    );
  };

  return <MyAppsBody state={state} reload={reload} updateItems={updateItems} updatesFailed={updates.status === "error"} onReloadUpdates={reloadUpdates} client={client} port={port} inventory={inventory} row={row} removing={removing} setRow={setRow}
    uninstall={uninstall} error={error} undos={undos} restore={restore} expire={expire} onBrowse={onBrowse} onUpdated={() => { reloadUpdates(); reload(); onChanged(); }} />;
}

/** R-MY-4: each offer keeps its own 5 s window; a restore in flight or a failed one stays until it settles or is read. */
function UndoToast({ undo, restore, expire }: { undo: Undo; restore(undo: Undo): void; expire(id: string): void }) {
  useEffect(() => {
    if (undo.status !== "idle") return;
    const timer = setTimeout(() => expire(undo.id), STORE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo.id, undo.status, expire]);
  return (
    <div className="mxs-toast" role="status">
      {undo.status === "failed" ? <>Couldn't restore {undo.app.name}. It's in Trash.</> : <>{undo.app.name} moved to Trash.</>}
      {undo.status !== "failed" ? <Button variant="secondary" size="sm" disabled={undo.status === "restoring"} onClick={() => restore(undo)}>Undo</Button> : null}
    </div>
  );
}

function MyAppsBody({ state, reload, updateItems, updatesFailed, onReloadUpdates, client, port, inventory, row, removing, setRow, uninstall, error, undos, restore, expire, onBrowse, onUpdated }: {
  state: Loadable<StoreInstalledPage>; reload(): void; updateItems: StoreUpdate[]; updatesFailed: boolean; onReloadUpdates(): void; client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp">;
  inventory: readonly StoreConnection[] | null | undefined; row: RowState; removing: string[]; setRow(row: RowState): void; uninstall(app: StoreInstalledApp): void;
  error: string | null; undos: Undo[]; restore(undo: Undo): void; expire(id: string): void; onBrowse(): void; onUpdated(): void;
}) {
  if (state.status === "loading") return <div className="mxs-pending" aria-busy="true" />;
  if (state.status === "error") {
    return <div className="mxs-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={reload}>Try again</Button></div>;
  }
  const { items, computer } = state.value;
  return (
    <section aria-labelledby="mxs-my-apps" className="mxs-my-apps">
      <h2 id="mxs-my-apps" className="mxs-page-title">My apps</h2>
      {items.length === 0 ? (
        <div className="mxs-empty-state">
          <p><strong>No Store apps on {computer.name} yet.</strong></p>
          <p className="mxs-muted">Apps you get from the Matrix Store show up here, with what they connect to.</p>
          <Button variant="primary" size="sm" onClick={onBrowse}>Browse the Store</Button>
        </div>
      ) : (
        <>
          <p className="mxs-muted">{items.length} app{items.length === 1 ? "" : "s"} installed on {computer.name}{updateItems.length > 0 ? ` · ${updateItems.length} update${updateItems.length === 1 ? "" : "s"}` : ""}</p>
          {updatesFailed ? <p className="mxs-inline-error" role="alert">Couldn't check for updates. <Button variant="ghost" size="sm" onClick={onReloadUpdates}>Try again</Button></p> : null}
          <UpdatesPanel client={client} updates={updateItems} onUpdated={onUpdated} onRefresh={onReloadUpdates} />
          <ul className="mxs-installed-list">
            {items.map(app => <InstalledRow key={app.slug} app={app} port={port} inventory={inventory} row={row} removing={removing.includes(app.slug)} setRow={setRow} onUninstall={uninstall} />)}
          </ul>
        </>
      )}
      {error ? <p className="mxs-inline-error" role="alert">{error}</p> : null}
      {undos.length > 0 ? (
        <div className="mxs-toasts">
          {undos.map(undo => <UndoToast key={undo.id} undo={undo} restore={restore} expire={expire} />)}
        </div>
      ) : null}
    </section>
  );
}
