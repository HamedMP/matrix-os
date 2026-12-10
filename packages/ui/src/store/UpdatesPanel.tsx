import { useState } from "react";
import { storeErrorCopy, type StoreOrgApprovalBlock, type StoreUpdate } from "@matrix-os/contracts/store";
import { OrgReleaseRequest } from "./OrgApprovalRequest.js";
import { StoreNeedsMatrix } from "./StoreParts.js";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { Button } from "../Button.js";

function readable(access: string): string {
  const [service = "", action = ""] = access.split(".");
  return `${service.replace(/_/g, " ")}: ${action.replace(/_/g, " ")}`;
}

/**
 * R-MY-1/R-MY-5: shown only when updates exist (never "0 updates" as a success). Updates that add
 * access ask first; an app edited on this computer is never overwritten; an update that needs a
 * newer Matrix than this computer runs says so instead of offering Update (R-ER-4).
 */
export function UpdatesPanel({ client, updates, onUpdated, onRefresh, onUpdateSystem }: {
  client: StoreClient; updates: StoreUpdate[]; onUpdated(): void; onRefresh(): void;
  /** The host's system update for this computer, offered on a row that needs a newer Matrix. */
  onUpdateSystem?(): void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  // `staleList` is the list the server just refused: Allow appears only once a refreshed list (with
  // the access and version the server will actually install) is on screen.
  const [confirming, setConfirming] = useState<{ slug: string; staleList: StoreUpdate[] | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The org refused this release and said which: the row offers to ask for it. Keyed by the release
  // it was refused for, so a newer release on refresh shows its own Update instead.
  const [asking, setAsking] = useState<{ slug: string; toVersion: string; block: StoreOrgApprovalBlock } | null>(null);
  if (updates.length === 0) return null;
  const run = async (update: StoreUpdate, allow: boolean) => {
    setBusy(update.slug); setError(null);
    // Allow approves exactly the access listed on this row; anything else the server asks for again.
    try { await client.updateApp(update.slug, allow, update.toVersion, allow ? update.newAccess : undefined); setConfirming(null); setAsking(null); onUpdated(); }
    catch (failure) {
      const code = failure instanceof StoreRequestError ? failure.code : "unknown";
      // The org's part is done (or never applied): the owner's own consent replaces any ask form.
      if (code === "approval_required") { setAsking(null); setConfirming({ slug: update.slug, staleList: updates }); onRefresh(); }
      else if (code === "org_approval_required" && failure instanceof StoreRequestError && failure.block) setAsking({ slug: update.slug, toVersion: update.toVersion, block: failure.block });
      // The release changed since this list was read: the refreshed row says what it needs.
      else if (code === "incompatible") { setError(storeErrorCopy(code)); onRefresh(); }
      else {
        setError(code === "conflict" ? `${update.name} was edited on this computer. Update it manually.` : storeErrorCopy(code));
        // The outcome may be unknown (Codex r11 P2-3): read the lists again, so an unsettled update shows as finishing.
        onRefresh();
      }
    } finally { setBusy(null); }
  };
  const refreshing = confirming !== null && confirming.staleList === updates;
  // 79.11 "Update all": only updates that need nothing from the owner (no new access, not edited
  // here, fit this computer, not still finishing). The rest keep their own button, which asks first.
  const unattended = updates.filter(update => !update.edited && !update.incompatible && !update.pending && update.newAccess.length === 0);
  const updateAll = async () => {
    setBusy("__all__"); setError(null);
    const failed: string[] = [];
    let updated = 0;
    for (const update of unattended) {
      try { await client.updateApp(update.slug, false, update.toVersion); updated += 1; }
      catch (failure) {
        console.warn("[store] update failed", failure instanceof StoreRequestError ? failure.code : "unknown");
        failed.push(update.name);
      }
    }
    setBusy(null);
    if (failed.length > 0) setError(`Couldn't update ${failed.join(", ")}. Try each one again.`);
    if (updated > 0) onUpdated(); else onRefresh();
  };
  return (
    <section aria-labelledby="mxst-updates" className="mxst-updates">
      <div className="mxst-section-head">
        <h3 id="mxst-updates" className="mxst-section-title">Updates available</h3>
        {unattended.length > 0 ? (
          <Button variant="secondary" size="sm" disabled={busy !== null} aria-busy={busy === "__all__"} onClick={() => void updateAll()}>Update all ({unattended.length})</Button>
        ) : null}
      </div>
      <ul className="mxst-rows">
        {updates.map(update => (
          <li key={update.slug} className="mxst-row">
            <span className="mxst-row__text">
              <strong>{update.name}</strong>
              <span className="mxst-meta">v{update.fromVersion} → v{update.toVersion}</span>
              {update.newAccess.length > 0 ? <span className="mxst-muted">Adds access to {update.newAccess.map(readable).join(", ")}</span> : null}
              {update.edited ? <span className="mxst-muted">Edited on this computer · Update manually</span> : null}
            </span>
            {update.pending ? (
              // The computer has not settled the last install or update: Update would only answer
              // busy, and an earlier org form must not offer it either (Codex r12 P2-3).
              <span className="mxst-muted" role="status">Finishing the last install or update</span>
            ) : asking?.slug === update.slug && asking.toVersion === update.toVersion ? (
              <OrgReleaseRequest client={client} block={asking.block} appName={update.name} version={update.toVersion}
                onStale={() => { setAsking(null); onRefresh(); }} onRecheck={() => run(update, false)} recheckBusy={busy === update.slug} />
            ) : update.edited ? null : update.incompatible ? (
              <StoreNeedsMatrix incompatible={update.incompatible} onUpdateSystem={onUpdateSystem} />
            ) : confirming?.slug === update.slug ? (
              <span className="mxst-installed__confirm">
                <Button variant="primary" size="sm" disabled={busy !== null || refreshing} aria-busy={refreshing || undefined} onClick={() => run(update, true)}>{refreshing ? "Checking the latest version…" : "Allow and update"}</Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirming(null)}>Not now</Button>
              </span>
            ) : (
              <Button variant="secondary" size="sm" disabled={busy !== null} aria-busy={busy === update.slug}
                onClick={() => (update.newAccess.length > 0 ? setConfirming({ slug: update.slug, staleList: null }) : run(update, false))}>Update</Button>
            )}
          </li>
        ))}
      </ul>
      {error ? <p className="mxst-inline-error" role="alert">{error}</p> : null}
    </section>
  );
}
