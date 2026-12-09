import { useCallback, useEffect, useState } from "react";
import { STORE_INSTALLED_PAGE_MAX, STORE_UNDO_MS, deriveStoreIntegrationStates, storeErrorCopy, type StoreConnection, type StoreInstalledApp, type StoreInstalledPage, type StoreUninstallResult, type StoreUpdatesPage } from "@matrix-os/contracts/store";
import { StoreAppIcon, StoreIntegrationChip } from "./StoreParts.js";
import { StoreRequestError, type StoreClient, type StorePort } from "./store-port.js";
import { useStoreLoad, type Loadable } from "./use-store-data.js";
import { UpdatesPanel } from "./UpdatesPanel.js";
import { Button } from "../Button.js";

/** One offer per removal, keyed by its Trash entry, so overlapping removals each keep their own Undo. */
type Undo = { id: string; app: StoreInstalledApp; result: StoreUninstallResult; status: "idle" | "restoring" | "failed" };

function codeOf(error: unknown): string {
  return error instanceof StoreRequestError ? error.code : "unknown";
}

function InstalledRow({ app, port, inventory, confirming, removing, onConfirm, onUninstall }: {
  app: StoreInstalledApp; port: Pick<StorePort, "iconUrl" | "openApp">; inventory: readonly StoreConnection[] | null | undefined;
  confirming: boolean; removing: boolean; onConfirm(slug: string | null): void; onUninstall(app: StoreInstalledApp): void;
}) {
  const readiness = deriveStoreIntegrationStates(app.worksWith, inventory ?? null);
  const states = app.worksWith.map((service, i) => app.integrationGrants?.some(grant => grant.id === service.id && !grant.granted)
    ? "not_granted" : readiness[i]?.state ?? "unknown");
  const limited = app.worksWith.filter((service, i) => !service.optional
    && (states[i] === "not_granted" || (inventory && states[i] !== "connected"))).map(service => service.name);
  return (
    <li className="mxst-installed" aria-busy={removing}>
      <StoreAppIcon src={port.iconUrl(app.icon)} name={app.name} size={36} />
      <span className="mxst-installed__name"><strong>{app.name}</strong><span className="mxst-meta">v{app.version} · {app.creator.name}</span></span>
      <span className="mxst-installed__chips">
        {app.worksWith.map((service, i) => <StoreIntegrationChip key={service.id} service={service} state={states[i] ?? "unknown"} />)}
        {app.quarantined ? <span className="mxst-limited" role="note">Removed from the Matrix Store for safety · Your data is kept</span>
          : limited.length > 0 ? <span className="mxst-limited" title={`Requires access to ${limited.join(", ")}`}>Limited</span> : null}
      </span>
      {removing ? <span className="mxst-muted" role="status">Removing…</span>
        : confirming ? (
          <span className="mxst-installed__confirm" role="group" aria-label={`Uninstall ${app.name}`}>
            <span className="mxst-muted">Move to Trash? Its data stays in your Matrix database.</span>
            <Button variant="secondary" size="sm" onClick={() => onUninstall(app)}>Move to Trash</Button>
            <Button variant="ghost" size="sm" onClick={() => onConfirm(null)}>Cancel</Button>
          </span>
        ) : (
          <span className="mxst-installed__actions">
            {/* The gateway refuses a quarantined app's documents, so Open is not offered. */}
            {app.quarantined ? null : <Button variant="secondary" size="sm" aria-label={`Open ${app.name}`} onClick={() => port.openApp(app.launchPath, app.name)}>Open</Button>}
            <Button variant="ghost" size="sm" aria-label={`Uninstall ${app.name}`} onClick={() => onConfirm(app.slug)}>Uninstall</Button>
          </span>
        )}
    </li>
  );
}

/** R-MY-1..4: installed Store apps on this computer, Open, and uninstall with a 5 s Undo. */
/** `refresh` changes when an install finishes elsewhere: the lists reload in place (an Undo offer stays). */
export function MyApps({ client, port, inventory, refresh = 0, onBrowse, onChanged }: {
  client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp" | "updateSystem">; inventory: readonly StoreConnection[] | null | undefined;
  refresh?: number; onBrowse(): void; onChanged(): void;
}) {
  const [state, reload] = useStoreLoad(`installed:${refresh}`, signal => client.installed(signal));
  const [updates, reloadUpdates] = useStoreLoad(`updates:${refresh}`, signal => client.updates(signal));
  const [confirmingSlug, setConfirmingSlug] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Record<string, true>>({});
  const [error, setError] = useState<string | null>(null);
  const [undos, setUndos] = useState<Undo[]>([]);
  // Every update names its own offer, so a settling restore never touches a newer one.
  const setOfferStatus = (id: string, status: Undo["status"]) => {
    setUndos(list => list.map(offer => offer.id === id ? { ...offer, status } : offer));
  };
  // Stable, so a re-render never restarts an offer's 5 s timer.
  const expire = useCallback((id: string) => setUndos(list => list.filter(u => u.id !== id)), []);

  // Never clear the row before the server confirms: it shows "Removing…" until then.
  const uninstall = (app: StoreInstalledApp) => {
    setConfirmingSlug(current => current === app.slug ? null : current);
    setRemoving(current => ({ ...current, [app.slug]: true }));
    setError(null);
    const done = () => setRemoving(current => {
      const { [app.slug]: _finished, ...pending } = current;
      return pending;
    });
    client.uninstall(app.slug).then(
      result => {
        done();
        const offer: Undo = { id: result.undo.entryId, app, result, status: "idle" };
        setUndos(list => [...list.filter(item => item.id !== offer.id), offer].slice(-STORE_INSTALLED_PAGE_MAX));
        reload(); reloadUpdates(); onChanged();
      },
      (failure: unknown) => { done(); setError(storeErrorCopy(codeOf(failure))); },
    );
  };
  const restore = (current: Undo) => {
    setOfferStatus(current.id, "restoring");
    client.restore(current.app.slug, { trashPath: current.result.undo.trashPath, entryId: current.result.undo.entryId }).then(
      () => { expire(current.id); reload(); reloadUpdates(); onChanged(); },
      () => setOfferStatus(current.id, "failed"),
    );
  };

  return (
    <section aria-labelledby="mxst-my-apps" className="mxst-my-apps">
      <h2 id="mxst-my-apps" className="mxst-page-title">My apps</h2>
      <MyAppsBody state={state} reload={reload} updates={updates}
        onReloadUpdates={reloadUpdates} client={client} port={port} inventory={inventory} confirmingSlug={confirmingSlug}
        removing={removing} onConfirm={setConfirmingSlug} uninstall={uninstall} onBrowse={onBrowse}
        onUpdated={() => { reloadUpdates(); reload(); onChanged(); }} />
      {error ? <p className="mxst-inline-error" role="alert">{error}</p> : null}
      {undos.length > 0 ? (
        <div className="mxst-toasts">
          {undos.map(undo => <UndoToast key={undo.id} undo={undo} restore={restore} expire={expire} />)}
        </div>
      ) : null}
    </section>
  );
}

/** A failed restore stays readable longer than the Undo window, and can be dismissed. */
const FAILED_UNDO_MS = 2 * STORE_UNDO_MS;

/** R-MY-4: each offer keeps its own 5 s window and shows the result of a restore. */
function UndoToast({ undo, restore, expire }: { undo: Undo; restore(undo: Undo): void; expire(id: string): void }) {
  useEffect(() => {
    if (undo.status === "restoring") return;
    const timer = setTimeout(() => expire(undo.id), undo.status === "failed" ? FAILED_UNDO_MS : STORE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo.id, undo.status, expire]);
  return (
    <div className="mxst-toast" role="status">
      {undo.status === "failed" ? <>Couldn't restore {undo.app.name}. It's in Trash.</> : <>{undo.app.name} moved to Trash.</>}
      {undo.status === "failed"
        ? <Button variant="ghost" size="sm" onClick={() => expire(undo.id)}>Dismiss</Button>
        : <Button variant="secondary" size="sm" disabled={undo.status === "restoring"} onClick={() => restore(undo)}>Undo</Button>}
    </div>
  );
}

function updateSummary(page: StoreUpdatesPage | null): string {
  const count = page?.items.length ?? 0;
  if (!count) return "";
  return ` · ${count} update${count === 1 ? "" : "s"}${page?.incomplete ? " shown" : ""}`;
}

function AppUpdates({ state, client, onUpdated, onRefresh, onUpdateSystem }: {
  state: Loadable<StoreUpdatesPage>; client: StoreClient; onUpdated(): void; onRefresh(): void; onUpdateSystem?(): void;
}) {
  if (state.status === "loading") return null;
  if (state.status === "error") {
    return <p className="mxst-inline-error" role="alert">Couldn't check for updates. <Button variant="ghost" size="sm" onClick={onRefresh}>Try again</Button></p>;
  }
  return (
    <>
      {state.value.incomplete ? <p className="mxst-muted" role="status">More updates are available.</p> : null}
      {/* Not an empty success: these apps are not known to be up to date. */}
      {state.value.unchecked ? (
        <p className="mxst-muted" role="status">Couldn't check {state.value.unchecked} app{state.value.unchecked === 1 ? "" : "s"} for updates. <Button variant="ghost" size="sm" onClick={onRefresh}>Check again</Button></p>
      ) : null}
      <UpdatesPanel client={client} updates={state.value.items} onUpdated={onUpdated} onRefresh={onRefresh} onUpdateSystem={onUpdateSystem} />
    </>
  );
}

function MyAppsBody({ state, reload, updates, onReloadUpdates, client, port, inventory, confirmingSlug, removing, onConfirm, uninstall, onBrowse, onUpdated }: {
  state: Loadable<StoreInstalledPage>; reload(): void; updates: Loadable<StoreUpdatesPage>; onReloadUpdates(): void; client: StoreClient; port: Pick<StorePort, "iconUrl" | "openApp" | "updateSystem">;
  inventory: readonly StoreConnection[] | null | undefined; confirmingSlug: string | null; removing: Readonly<Record<string, true>>; onConfirm(slug: string | null): void;
  uninstall(app: StoreInstalledApp): void; onBrowse(): void; onUpdated(): void;
}) {
  if (state.status === "loading") return <div className="mxst-pending" aria-busy="true" />;
  if (state.status === "error") {
    return <div className="mxst-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={reload}>Try again</Button></div>;
  }
  const { items, computer } = state.value;
  const updatePage = updates.status === "ready" ? updates.value : null;
  return (
    <>
      {items.length === 0 ? (
        <div className="mxst-empty-state">
          <p><strong>No apps yet</strong></p>
          <p className="mxst-muted">Apps you get show up here.</p>
          <Button variant="primary" size="sm" onClick={onBrowse}>Browse</Button>
        </div>
      ) : (
        <>
          <p className="mxst-muted">{items.length} app{items.length === 1 ? "" : "s"} installed on {computer.name}
            {updateSummary(updatePage)}
          </p>
          <AppUpdates state={updates} client={client} onUpdated={onUpdated} onRefresh={onReloadUpdates} onUpdateSystem={port.updateSystem ? () => port.updateSystem?.() : undefined} />
          <ul className="mxst-installed-list">
            {items.map(app => <InstalledRow key={app.slug} app={app} port={port} inventory={inventory} confirming={confirmingSlug === app.slug} removing={Object.hasOwn(removing, app.slug)} onConfirm={onConfirm} onUninstall={uninstall} />)}
          </ul>
        </>
      )}
    </>
  );
}
