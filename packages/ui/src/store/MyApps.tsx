import { useEffect, useState } from "react";
import { STORE_UNDO_MS, deriveStoreIntegrationStates, storeErrorCopy, type StoreConnection, type StoreInstalledApp, type StoreInstalledPage, type StoreUninstallResult } from "@matrix-os/contracts/store";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort, type StoreUpdate } from "./store-port.js";
import { useStoreLoad, type Loadable } from "./use-store-data.js";
import { UpdatesPanel } from "./UpdatesPanel.js";
import { Button } from "../Button.js";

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
    <li className="mxst-installed" aria-busy={mine?.kind === "removing"}>
      <StoreAppIcon src={port.iconUrl(app.icon)} name={app.name} size={36} />
      <span className="mxst-installed__name"><strong>{app.name}</strong><span className="mxst-meta">v{app.version} · {app.creator.name}</span></span>
      <span className="mxst-installed__chips">
        {app.worksWith.map((service, i) => <StoreIntegrationChip key={service.id} service={service} state={states[i]?.state ?? "unknown"} />)}
        {limited.length > 0 ? <span className="mxst-limited" title={`Connect ${limited.join(", ")} to use everything`}>Limited</span> : null}
      </span>
      {mine?.kind === "removing" ? <span className="mxst-muted" role="status">Removing…</span>
        : mine?.kind === "confirm" ? (
          <span className="mxst-installed__confirm" role="group" aria-label={`Uninstall ${app.name}`}>
            <span className="mxst-muted">Move to Trash? Its data stays in your Matrix database.</span>
            <Button variant="secondary" size="sm" onClick={() => onUninstall(app)}>Move to Trash</Button>
            <Button variant="ghost" size="sm" onClick={() => setRow(null)}>Cancel</Button>
          </span>
        ) : (
          <span className="mxst-installed__actions">
            <Button variant="secondary" size="sm" aria-label={`Open ${app.name}`} onClick={() => port.openApp(app.launchPath, app.name)}>Open</Button>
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
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);

  // A failed restore stays readable for twice the Undo window, and can be dismissed sooner.
  useEffect(() => {
    if (!undo || undo.status === "restoring") return;
    const timer = setTimeout(() => setUndo(null), undo.status === "failed" ? 2 * STORE_UNDO_MS : STORE_UNDO_MS);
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
    uninstall={uninstall} error={error} undo={undo} restore={restore} onDismissUndo={() => setUndo(null)} onBrowse={onBrowse} onUpdated={() => { reloadUpdates(); reload(); onChanged(); }} />;
}


function MyAppsBody({ state, reload, updateItems, updatesFailed, onReloadUpdates, client, port, inventory, row, setRow, uninstall, error, undo, restore, onDismissUndo, onBrowse, onUpdated }: {
  state: Loadable<StoreInstalledPage>; reload(): void; updateItems: StoreUpdate[]; updatesFailed: boolean; onReloadUpdates(): void; client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp">;
  inventory: readonly StoreConnection[] | null | undefined; row: RowState; setRow(row: RowState): void; uninstall(app: StoreInstalledApp): void;
  error: string | null; undo: Undo | null; restore(undo: Undo): void; onDismissUndo(): void; onBrowse(): void; onUpdated(): void;
}) {
  if (state.status === "loading") return <div className="mxst-pending" aria-busy="true" />;
  if (state.status === "error") {
    return <div className="mxst-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={reload}>Try again</Button></div>;
  }
  const { items, computer } = state.value;
  return (
    <section aria-labelledby="mxst-my-apps" className="mxst-my-apps">
      <h2 id="mxst-my-apps" className="mxst-page-title">My apps</h2>
      {items.length === 0 ? (
        <div className="mxst-empty-state">
          <p><strong>No apps yet</strong></p>
          <p className="mxst-muted">Apps you get show up here.</p>
          <Button variant="primary" size="sm" onClick={onBrowse}>Browse</Button>
        </div>
      ) : (
        <>
          <p className="mxst-muted">{items.length} app{items.length === 1 ? "" : "s"} installed on {computer.name}{updateItems.length > 0 ? ` · ${updateItems.length} update${updateItems.length === 1 ? "" : "s"}` : ""}</p>
          {updatesFailed ? <p className="mxst-inline-error" role="alert">Couldn't check for updates. <Button variant="ghost" size="sm" onClick={onReloadUpdates}>Try again</Button></p> : null}
          <UpdatesPanel client={client} updates={updateItems} onUpdated={onUpdated} onRefresh={onReloadUpdates} />
          <ul className="mxst-installed-list">
            {items.map(app => <InstalledRow key={app.slug} app={app} port={port} inventory={inventory} row={row} setRow={setRow} onUninstall={uninstall} />)}
          </ul>
        </>
      )}
      {error ? <p className="mxst-inline-error" role="alert">{error}</p> : null}
      {undo ? <UndoToast undo={undo} restore={restore} onDismiss={onDismissUndo} /> : null}
    </section>
  );
}

/** R-MY-4: "moved to Trash" with Undo; a failed restore says so and can be dismissed. */
function UndoToast({ undo, restore, onDismiss }: { undo: Undo; restore(undo: Undo): void; onDismiss(): void }) {
  const failed = undo.status === "failed";
  return (
    <div className="mxst-toast" role="status">
      {failed ? <>Couldn't restore {undo.app.name}. It's in Trash.</> : <>{undo.app.name} moved to Trash.</>}
      {failed
        ? <Button variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
        : <Button variant="secondary" size="sm" disabled={undo.status === "restoring"} onClick={() => restore(undo)}>Undo</Button>}
    </div>
  );
}
