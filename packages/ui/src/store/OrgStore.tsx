import { useState } from "react";
import { storeErrorCopy, type StoreOrgPolicy, type StoreOrgStore } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { useStoreLoad } from "./use-store-data.js";

const POLICIES: { id: StoreOrgPolicy; label: string; detail: string }[] = [
  { id: "low_risk_instant", label: "Low-risk apps install instantly", detail: "Apps asking for mail, files, payments or admin scopes need approval." },
  { id: "admin_all", label: "Admin approves everything", detail: "Every public app waits for an admin." },
  { id: "anything", label: "Anything allowed", detail: "Members install any public app." },
];

function codeOf(error: unknown): string { return error instanceof StoreRequestError ? error.code : "unknown"; }

/** 79.24 <Org> store: policy, approval queue and approved broad-access apps (R-OR-1..4). */
export function OrgStore({ client, orgId }: { client: StoreClient; orgId: string }) {
  const [state, reload] = useStoreLoad(`org:${orgId}`, signal => client.orgStore(orgId, signal));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const act = async (action: Parameters<StoreClient["orgAction"]>[1]) => {
    setBusy(true); setNotice(null);
    try { await client.orgAction(orgId, action); }
    catch (error) { const code = codeOf(error); setNotice(code === "conflict" ? "Changed elsewhere · Review" : storeErrorCopy(code)); }
    finally { setBusy(false); reload(); }
  };
  if (state.status === "loading") return <div className="mxs-pending" aria-busy="true" />;
  if (state.status === "error") return <div className="mxs-error" role="alert"><p>{storeErrorCopy(state.code)}</p><button type="button" className="mxs-btn mxs-btn--soft" onClick={reload}>Try again</button></div>;
  return <OrgStoreBody store={state.value} busy={busy} notice={notice} act={act} />;
}

function OrgStoreBody({ store, busy, notice, act }: { store: StoreOrgStore; busy: boolean; notice: string | null; act(action: Parameters<StoreClient["orgAction"]>[1]): void }) {
  const admin = store.role === "admin";
  return (
    <section className="mxs-org" aria-labelledby="mxs-org-title">
      <h2 id="mxs-org-title" className="mxs-page-title">{store.org.name} store <span className="mxs-muted">· {store.memberCount} member{store.memberCount === 1 ? "" : "s"}{admin ? " · you are an admin" : ""}</span></h2>
      {notice ? <p className="mxs-banner" role="alert">{notice}</p> : null}
      <section aria-labelledby="mxs-org-queue">
        <h3 id="mxs-org-queue" className="mxs-section-title">{admin ? "Waiting for approval" : "Your requests"}</h3>
        {store.queue.length === 0 ? <p className="mxs-muted">{admin ? "No requests are waiting." : "You have no requests waiting."}</p> : (
          <ul className="mxs-rows">
            {store.queue.map(request => (
              <li key={request.id} className="mxs-row mxs-org-request">
                <span className="mxs-row__text">
                  <strong>{request.listingName}</strong>
                  <span className="mxs-meta">{request.requester} · {new Date(request.createdAt).toLocaleDateString()}</span>
                  {request.reason ? <q className="mxs-muted">{request.reason}</q> : null}
                  {request.scopes.length ? <span className="mxs-muted">Can: {request.scopes.map(s => s.replace(".", ": ").replace(/_/g, " ")).join(" · ")}</span> : null}
                </span>
                {admin ? (
                  <span className="mxs-installed__actions">
                    <button type="button" className="mxs-btn mxs-btn--primary" disabled={busy} onClick={() => act({ type: "decide", requestId: request.id, baseRevision: request.revision, decision: "approved" })}>Approve</button>
                    <button type="button" className="mxs-btn mxs-btn--ghost" disabled={busy} onClick={() => act({ type: "decide", requestId: request.id, baseRevision: request.revision, decision: "declined" })}>Decline</button>
                  </span>
                ) : <span className="mxs-state-pill">Waiting</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin ? (
        <section aria-labelledby="mxs-org-policy" className="mxs-form">
          <h3 id="mxs-org-policy" className="mxs-section-title">Public apps for members</h3>
          <div role="radiogroup" aria-labelledby="mxs-org-policy" className="mxs-radio-list">
            {POLICIES.map(policy => (
              <label key={policy.id} className="mxs-radio">
                <input type="radio" name="org-policy" checked={store.policy === policy.id} disabled={busy} onChange={() => act({ type: "set_policy", baseRevision: store.policyRevision, policy: policy.id })} />
                <strong>{policy.label}</strong> <span className="mxs-muted">{policy.detail}</span>
              </label>
            ))}
          </div>
        </section>
      ) : null}
      {/* R-OR-4: never "Approved by you · 0" as a list. */}
      {admin && store.approved.length > 0 ? (
        <section aria-labelledby="mxs-org-approved">
          <h3 id="mxs-org-approved" className="mxs-section-title">Approved by you · {store.approved.length} broad-access app{store.approved.length === 1 ? "" : "s"}</h3>
          <ul className="mxs-rows">
            {store.approved.map(item => (
              <li key={item.listingId} className="mxs-row">
                <span className="mxs-row__text"><strong>{item.name}</strong></span>
                <label className="mxs-inline-check"><input type="checkbox" checked={item.enabled} disabled={busy} onChange={e => act({ type: "set_approval", listingId: item.listingId, enabled: e.target.checked })} /> Allowed</label>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
