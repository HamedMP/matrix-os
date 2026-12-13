import { useState } from "react";
import { StoreOrgDecisionResultSchema, storeErrorCopy, type StoreOrgPolicy, type StoreOrgStore } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { useStoreLoad } from "./use-store-data.js";
import { Button } from "../Button.js";

const POLICIES: { id: StoreOrgPolicy; label: string; detail: string }[] = [
  { id: "low_risk_instant", label: "Low-risk apps install instantly", detail: "Apps asking for mail, files, payments or admin scopes need approval." },
  { id: "admin_all", label: "Admin approves everything", detail: "Every public app waits for an admin." },
  { id: "anything", label: "Anything allowed", detail: "Members install any public app." },
];

function codeOf(error: unknown): string { return error instanceof StoreRequestError ? error.code : "unknown"; }

type OrgAction = Parameters<StoreClient["orgAction"]>[1];
type OrgRequest = StoreOrgStore["queue"][number];
/** Called with the action's answer; a returned string becomes the notice. */
type Describe = (answer: unknown) => string | null;

/** A refused org action in words; an approval past the cap says how the admin starts over (Codex r8 P2-1). */
function orgActionFailure(action: OrgAction, code: string): string {
  if (code === "conflict") return "Changed elsewhere · Review";
  if (code === "too_large" && action.type === "decide") return "This app already has a lot of approved access. Switch it off under Approved by you, then approve this request again.";
  return storeErrorCopy(code);
}

const scopeLabel = (scope: string) => scope.replace(".", ": ").replace(/_/g, " ");

/** A coverage note after approving: the live release may still ask for more than what was approved. */
const describeApproval = (request: OrgRequest): Describe => answer => {
  const result = StoreOrgDecisionResultSchema.safeParse(answer);
  return result.success && result.data.status === "approved" && !result.data.coversLive
    ? `Approved ${request.version ?? "this version"}. The live version asks for more, so it still needs approval.`
    : null;
};

/** 79.24 <Org> store: policy, approval queue and approved broad-access apps (R-OR-1..4). */
export function OrgStore({ client, orgId }: { client: StoreClient; orgId: string }) {
  const [state, reload] = useStoreLoad(`org:${orgId}`, signal => client.orgStore(orgId, signal));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const act = async (action: OrgAction, describe?: Describe) => {
    setBusy(true); setNotice(null);
    try { const answer = await client.orgAction(orgId, action); setNotice(describe?.(answer) ?? null); }
    catch (error) { setNotice(orgActionFailure(action, codeOf(error))); }
    finally { setBusy(false); reload(); }
  };
  if (state.status === "loading") return <div className="mxst-pending" aria-busy="true" />;
  if (state.status === "error") return <div className="mxst-error" role="alert"><p>{storeErrorCopy(state.code)}</p><Button variant="secondary" size="sm" onClick={reload}>Try again</Button></div>;
  return <OrgStoreBody store={state.value} busy={busy} notice={notice} act={act} />;
}

function OrgStoreBody({ store, busy, notice, act }: { store: StoreOrgStore; busy: boolean; notice: string | null; act(action: OrgAction, describe?: Describe): void }) {
  const admin = store.role === "admin";
  return (
    <section className="mxst-org" aria-labelledby="mxst-org-title">
      <h2 id="mxst-org-title" className="mxst-page-title">{store.org.name} store <span className="mxst-muted">· {store.memberCount} member{store.memberCount === 1 ? "" : "s"}{admin ? " · you are an admin" : ""}</span></h2>
      {notice ? <p className="mxst-banner" role="alert">{notice}</p> : null}
      <section aria-labelledby="mxst-org-queue">
        <h3 id="mxst-org-queue" className="mxst-section-title">{admin ? "Waiting for approval" : "Your requests"}</h3>
        {store.queue.length === 0 ? <p className="mxst-muted">{admin ? "No requests are waiting." : "You have no requests waiting."}</p> : (
          <ul className="mxst-rows">
            {store.queue.map(request => <OrgRequestRow key={request.id} request={request} admin={admin} busy={busy} act={act} />)}
          </ul>
        )}
      </section>
      {admin ? (
        <section aria-labelledby="mxst-org-policy" className="mxst-form">
          <h3 id="mxst-org-policy" className="mxst-section-title">Public apps for members</h3>
          <div role="radiogroup" aria-labelledby="mxst-org-policy" className="mxst-radio-list">
            {POLICIES.map(policy => (
              <label key={policy.id} className="mxst-radio">
                <input type="radio" name="org-policy" checked={store.policy === policy.id} disabled={busy} onChange={() => act({ type: "set_policy", baseRevision: store.policyRevision, policy: policy.id })} />
                <strong>{policy.label}</strong> <span className="mxst-muted">{policy.detail}</span>
              </label>
            ))}
          </div>
        </section>
      ) : null}
      {/* R-OR-4: never "Approved by you · 0" as a list. */}
      {admin && store.approved.length > 0 ? (
        <section aria-labelledby="mxst-org-approved">
          <h3 id="mxst-org-approved" className="mxst-section-title">Approved by you · {store.approved.length} broad-access app{store.approved.length === 1 ? "" : "s"}</h3>
          <ul className="mxst-rows">
            {store.approved.map(item => (
              <li key={item.listingId} className="mxst-row">
                <span className="mxst-row__text"><strong>{item.name}</strong></span>
                <label className="mxst-inline-check"><input type="checkbox" checked={item.enabled} disabled={busy} onChange={e => act({ type: "set_approval", listingId: item.listingId, enabled: e.target.checked, baseRevision: item.revision })} /> Allowed</label>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}

/**
 * One request (79.24): the release it is for and every scope that release asks for, since an
 * approval grants exactly that set (Codex r7 P0-2). Approve echoes the release and the set's digest.
 */
function OrgRequestRow({ request, admin, busy, act }: { request: OrgRequest; admin: boolean; busy: boolean; act(action: OrgAction, describe?: Describe): void }) {
  const versionId = request.versionId;
  const named = versionId !== null;
  return (
    <li className="mxst-row mxst-org-request">
      <span className="mxst-row__text">
        <strong>{request.listingName}</strong>
        <span className="mxst-meta">{[request.requester, new Date(request.createdAt).toLocaleDateString(), request.version ? `version ${request.version}` : null].filter(Boolean).join(" · ")}</span>
        {request.reason ? <q className="mxst-muted">{request.reason}</q> : null}
        {request.scopes.length ? (
          <ul className="mxst-org-request__scopes" aria-label={`${request.listingName}${request.version ? ` ${request.version}` : ""} can`}>
            {request.scopes.map(scope => <li key={scope}>{scopeLabel(scope)}</li>)}
          </ul>
        ) : null}
        {named && !request.current ? <span className="mxst-muted" role="note">A newer version is live. It may ask for more access.</span> : null}
        {admin && !named ? <span className="mxst-muted" role="note">This request doesn&apos;t say which version. Decline it and ask for a new one.</span> : null}
      </span>
      {admin ? (
        <span className="mxst-installed__actions">
          {versionId !== null ? (
            <Button variant="primary" size="sm" disabled={busy}
              onClick={() => act({ type: "decide", requestId: request.id, baseRevision: request.revision, decision: "approved", versionId, scopesDigest: request.scopesDigest }, describeApproval(request))}>Approve</Button>
          ) : null}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => act({ type: "decide", requestId: request.id, baseRevision: request.revision, decision: "declined" })}>Decline</Button>
        </span>
      ) : <span className="mxst-state-pill">Waiting</span>}
    </li>
  );
}
