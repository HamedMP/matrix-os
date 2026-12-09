import { useState } from "react";
import { storeErrorCopy, type StoreInstallPlan, type StoreOrgApprovalBlock } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { Button } from "../Button.js";

/** 79.25: the member asks the org to approve a broad app instead of waiting with nothing. */
export function OrgApprovalRequest({ client, plan }: { client: StoreClient; plan: StoreInstallPlan & { org: NonNullable<StoreInstallPlan["org"]> } }) {
  const [reason, setReason] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "sending" | "sent" } | { kind: "error"; code: string }>({ kind: "idle" });
  const send = async () => {
    setState({ kind: "sending" });
    try { await client.orgAction(plan.org.id, { type: "request", listingId: plan.listingId, reason: reason.trim() }); setState({ kind: "sent" }); }
    catch (error) { setState({ kind: "error", code: error instanceof StoreRequestError ? error.code : "unknown" }); }
  };
  if (state.kind === "sent") return <p role="status" className="mxst-banner">Request sent. An admin at {plan.org.name} will see it, and you'll get a notification when they decide.</p>;
  return (
    <section aria-labelledby="mxst-org-ask" className="mxst-form">
      <h3 id="mxst-org-ask" className="mxst-dialog__heading">{plan.org.name} approves public apps first</h3>
      <p className="mxst-muted">Ask {plan.org.name} to approve {plan.name}. The admin will see it can: {plan.permissions.length ? plan.permissions.map(p => `${p.serviceName} (${p.actions.join(", ").replace(/_/g, " ")})`).join("; ") : "use only its own tables"}.</p>
      <label className="mxst-field">Why you need it <span className="mxst-muted">{reason.length} of 280</span>
        <textarea value={reason} maxLength={280} rows={3} onChange={event => setReason(event.target.value)} />
      </label>
      {state.kind === "error" ? <p className="mxst-inline-error" role="alert">{storeErrorCopy(state.code)}</p> : null}
      <div className="mxst-dialog__actions"><Button variant="primary" size="sm" disabled={state.kind === "sending"} onClick={send}>Ask {plan.org.name} to approve {plan.name}</Button></div>
    </section>
  );
}

/**
 * 79.25 for an update (Codex r7 P1-2): the org refused this exact release, so the member asks for
 * that release (its versionId), not the app in general. `conflict` means a newer release is live.
 */
export function OrgReleaseRequest({ client, block, appName, version, onStale, onRecheck, recheckBusy = false }: {
  client: StoreClient; block: StoreOrgApprovalBlock; appName: string; version: string; onStale(): void;
  /** Tries the update again: after the org decides, it goes through (or is refused again). */
  onRecheck(): void; recheckBusy?: boolean;
}) {
  const recheck = <Button variant="ghost" size="sm" disabled={recheckBusy} aria-busy={recheckBusy || undefined} onClick={onRecheck}>Check again</Button>;
  const [reason, setReason] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "sending" | "sent" } | { kind: "error"; code: string }>({ kind: "idle" });
  const send = async () => {
    setState({ kind: "sending" });
    try {
      await client.orgAction(block.org.id, { type: "request", listingId: block.listingId, versionId: block.versionId, reason: reason.trim() });
      setState({ kind: "sent" });
    } catch (error) {
      const code = error instanceof StoreRequestError ? error.code : "unknown";
      setState({ kind: "error", code });
      if (code === "conflict") onStale();
    }
  };
  if (state.kind === "sent") {
    return (
      <span className="mxst-installed__confirm">
        <span role="status" className="mxst-muted">Request sent. An admin at {block.org.name} will see it, and you&apos;ll get a notification when they decide.</span>
        {recheck}
      </span>
    );
  }
  const label = `Ask ${block.org.name} to approve ${appName} ${version}`;
  return (
    <div role="group" aria-label={label} className="mxst-form mxst-org-ask">
      <p className="mxst-muted">{block.org.name} approves this version of {appName} first.</p>
      <label className="mxst-field">Why you need it <span className="mxst-muted">{reason.length} of 280</span>
        <textarea value={reason} maxLength={280} rows={2} onChange={event => setReason(event.target.value)} />
      </label>
      {state.kind === "error" ? <p className="mxst-inline-error" role="alert">{state.code === "conflict" ? "A newer version came out. Check its update again." : storeErrorCopy(state.code)}</p> : null}
      <div className="mxst-dialog__actions">{recheck}<Button variant="primary" size="sm" disabled={state.kind === "sending"} onClick={send}>Ask {block.org.name}</Button></div>
    </div>
  );
}
