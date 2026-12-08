import { useEffect, useState } from "react";
import { STORE_UNDO_MS, deriveStoreIntegrationStates, storeErrorCopy, type StoreConnection, type StoreInstalledApp, type StoreInstalledPage, type StoreUninstallResult } from "@matrix-os/contracts/store";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort, type StoreUpdate } from "./store-port.js";
import { useStoreLoad, type Loadable } from "./use-store-data.js";
import { UpdatesPanel } from "./UpdatesPanel.js";

type RowState = { slug: string; kind: "confirm" } | { slug: string; kind: "removing" } | null;
type Undo = { app: StoreInstalledApp; result: StoreUninstallResult; status: "idle" | "restoring" | "failed" };

function codeOf(error: unknown): string {
  return error instanceof StoreRequestError ? error.code : "unknown";
}

function limitedBy(app: StoreInstalledApp, inventory: readonly StoreConnection[] | null | undefined): string[] {
  if (!inventory) return [];
  const states = deriveStoreIntegrationStates(app.worksWith, inventory);
  return app.worksWith.filter((service, i) => !service.optional && states[i]?.state !== "connected").map(s => s.name);
}

function InstalledRow({ app, port, inventory, row, setRow, onUninstall }: {
  app: StoreInstalledApp; port: Pick<StorePort, "iconUrl" | "openApp">; inventory: readonly StoreConnection[] | null | undefined;
  row: RowState; setRow(row: RowState): void; onUninstall(app: StoreInstalledApp): void;
}) {
  const limited = limitedBy(app, inventory);
  const states = deriveStoreIntegrationStates(app.worksWith, inventory ?? null);
  const mine = row?.slug === app.slug ? row : null;
  return (
    <li className="mxs-installed" aria-busy={mine?.kind === "removing"}>
      <StoreAppIcon src={port.iconUrl(app.icon)} name={app.name} size={36} />
      <span className="mxs-installed__name"><strong>{app.name}</strong><span className="mxs-meta">v{app.version} · {app.creator.name}</span></span>
      <span className="mxs-installed__chips">
        {app.worksWith.map((service, i) => <StoreIntegrationChip key={service.id} service={service} state={states[i]?.state ?? "unknown"} />)}
        {limited.length > 0 ? <span className="mxs-limited" title={`Connect ${limited.join(", ")} to use everything`}>Limited</span> : null}
      </span>
      {mine?.kind === "removing" ? <span className="mxs-muted" role="status">Removing…</span>
        : mine?.kind === "confirm" ? (
          <span className="mxs-installed__confirm" role="group" aria-label={`Uninstall ${app.name}`}>
            <span className="mxs-muted">Move to Trash? Its data stays in your Matrix database.</span>
            <button type="button" className="mxs-btn mxs-btn--soft" onClick={() => onUninstall(app)}>Move to Trash</button>
            <button type="button" className="mxs-btn mxs-btn--ghost" onClick={() => setRow(null)}>Cancel</button>
          </span>
        ) : (
          <span className="mxs-installed__actions">
            <button type="button" className="mxs-btn mxs-btn--soft" aria-label={`Open ${app.name}`} onClick={() => port.openApp(app.launchPath, app.name)}>Open</button>
            <button type="button" className="mxs-btn mxs-btn--ghost" aria-label={`Uninstall ${app.name}`} onClick={() => setRow({ slug: app.slug, kind: "confirm" })}>Uninstall</button>
          </span>
        )}
    </li>
  );
}

/** R-MY-1..4: installed Store apps on this computer, Open, and uninstall with a 5 s Undo. */
export function MyApps({ client, port, inventory, onBrowse, onChanged }: {
  client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp">; inventory: readonly StoreConnection[] | null | undefined;
  onBrowse(): void; onChanged(): void;
}) {
  const [state, reload] = useStoreLoad("installed", signal => client.installed(signal));
  const [updates, reloadUpdates] = useStoreLoad("updates", signal => client.updates(signal));
  const updateItems = updates.status === "ready" ? updates.value : [];
  const [row, setRow] = useState<RowState>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);

  useEffect(() => {
    if (!undo || undo.status !== "idle") return;
    const timer = setTimeout(() => setUndo(null), STORE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  // Never clear the row before the server confirms: it shows "Removing…" until then.
  const uninstall = (app: StoreInstalledApp) => {
    setRow({ slug: app.slug, kind: "removing" });
    setError(null);
    client.uninstall(app.slug).then(
      result => { setRow(null); setUndo({ app, result, status: "idle" }); reload(); reloadUpdates(); onChanged(); },
      (failure: unknown) => { setRow(null); setError(storeErrorCopy(codeOf(failure))); },
    );
  };
  const restore = (current: Undo) => {
    setUndo({ ...current, status: "restoring" });
    client.restore(current.app.slug, { trashPath: current.result.undo.trashPath, entryId: current.result.undo.entryId }).then(
      () => { setUndo(null); reload(); reloadUpdates(); onChanged(); },
      () => setUndo({ ...current, status: "failed" }),
    );
  };

  return <MyAppsBody state={state} reload={reload} updateItems={updateItems} updatesFailed={updates.status === "error"} onReloadUpdates={reloadUpdates} client={client} port={port} inventory={inventory} row={row} setRow={setRow}
    uninstall={uninstall} error={error} undo={undo} restore={restore} onBrowse={onBrowse} onUpdated={() => { reloadUpdates(); reload(); onChanged(); }} />;
}


function MyAppsBody({ state, reload, updateItems, updatesFailed, onReloadUpdates, client, port, inventory, row, setRow, uninstall, error, undo, restore, onBrowse, onUpdated }: {
  state: Loadable<StoreInstalledPage>; reload(): void; updateItems: StoreUpdate[]; updatesFailed: boolean; onReloadUpdates(): void; client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp">;
  inventory: readonly StoreConnection[] | null | undefined; row: RowState; setRow(row: RowState): void; uninstall(app: StoreInstalledApp): void;
  error: string | null; undo: Undo | null; restore(undo: Undo): void; onBrowse(): void; onUpdated(): void;
}) {
  if (state.status === "loading") return <div className="mxs-pending" aria-busy="true" />;
  if (state.status === "error") {
    return <div className="mxs-error" role="alert"><p>{storeErrorCopy(state.code)}</p><button type="button" className="mxs-btn mxs-btn--soft" onClick={reload}>Try again</button></div>;
  }
  const { items, computer } = state.value;
  return (
    <section aria-labelledby="mxs-my-apps" className="mxs-my-apps">
      <h2 id="mxs-my-apps" className="mxs-page-title">My apps</h2>
      {items.length === 0 ? (
        <div className="mxs-empty-state">
          <p><strong>No Store apps on {computer.name} yet.</strong></p>
          <p className="mxs-muted">Apps you get from the Matrix Store show up here, with what they connect to.</p>
          <button type="button" className="mxs-btn mxs-btn--primary" onClick={onBrowse}>Browse the Store</button>
        </div>
      ) : (
        <>
          <p className="mxs-muted">{items.length} app{items.length === 1 ? "" : "s"} installed on {computer.name}{updateItems.length > 0 ? ` · ${updateItems.length} update${updateItems.length === 1 ? "" : "s"}` : ""}</p>
          {updatesFailed ? <p className="mxs-inline-error" role="alert">Couldn't check for updates. <button type="button" className="mxs-btn mxs-btn--ghost" onClick={onReloadUpdates}>Try again</button></p> : null}
          <UpdatesPanel client={client} updates={updateItems} onUpdated={onUpdated} onRefresh={onReloadUpdates} />
          <ul className="mxs-installed-list">
            {items.map(app => <InstalledRow key={app.slug} app={app} port={port} inventory={inventory} row={row} setRow={setRow} onUninstall={uninstall} />)}
          </ul>
        </>
      )}
      {error ? <p className="mxs-inline-error" role="alert">{error}</p> : null}
      {undo ? (
        <div className="mxs-toast" role="status">
          {undo.status === "failed" ? <>Couldn't restore {undo.app.name}. It's in Trash.</> : <>{undo.app.name} moved to Trash.</>}
          {undo.status !== "failed" ? <button type="button" className="mxs-btn mxs-btn--soft" disabled={undo.status === "restoring"} onClick={() => restore(undo)}>Undo</button> : null}
        </div>
      ) : null}
    </section>
  );
}
