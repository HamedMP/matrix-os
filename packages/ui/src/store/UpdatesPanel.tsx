import { useState } from "react";
import { storeErrorCopy } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient, type StoreUpdate } from "./store-port.js";

function readable(access: string): string {
  const [service = "", action = ""] = access.split(".");
  return `${service.replace(/_/g, " ")}: ${action.replace(/_/g, " ")}`;
}

/**
 * R-MY-1/R-MY-5: shown only when updates exist (never "0 updates" as a success). Updates that add
 * access ask first; an app edited on this computer is never overwritten.
 */
export function UpdatesPanel({ client, updates, onUpdated }: { client: StoreClient; updates: StoreUpdate[]; onUpdated(): void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (updates.length === 0) return null;
  const run = async (update: StoreUpdate, allow: boolean) => {
    setBusy(update.slug); setError(null);
    try { await client.updateApp(update.slug, allow); setConfirming(null); onUpdated(); }
    catch (failure) {
      const code = failure instanceof StoreRequestError ? failure.code : "unknown";
      if (code === "approval_required") setConfirming(update.slug);
      else setError(code === "conflict" ? `${update.name} was edited on this computer. Update it manually.` : storeErrorCopy(code));
    } finally { setBusy(null); }
  };
  return (
    <section aria-labelledby="mxs-updates" className="mxs-updates">
      <h3 id="mxs-updates" className="mxs-section-title">Updates available</h3>
      <ul className="mxs-rows">
        {updates.map(update => (
          <li key={update.slug} className="mxs-row">
            <span className="mxs-row__text">
              <strong>{update.name}</strong>
              <span className="mxs-meta">v{update.fromVersion} → v{update.toVersion}</span>
              {update.newAccess.length > 0 ? <span className="mxs-muted">Adds access to {update.newAccess.map(readable).join(", ")}</span> : null}
              {update.edited ? <span className="mxs-muted">Edited on this computer · Update manually</span> : null}
            </span>
            {update.edited ? null : confirming === update.slug ? (
              <span className="mxs-installed__confirm">
                <button type="button" className="mxs-btn mxs-btn--primary" disabled={busy !== null} onClick={() => run(update, true)}>Allow and update</button>
                <button type="button" className="mxs-btn mxs-btn--ghost" onClick={() => setConfirming(null)}>Not now</button>
              </span>
            ) : (
              <button type="button" className="mxs-btn mxs-btn--soft" disabled={busy !== null} aria-busy={busy === update.slug}
                onClick={() => (update.newAccess.length > 0 ? setConfirming(update.slug) : run(update, false))}>Update</button>
            )}
          </li>
        ))}
      </ul>
      {error ? <p className="mxs-inline-error" role="alert">{error}</p> : null}
    </section>
  );
}
