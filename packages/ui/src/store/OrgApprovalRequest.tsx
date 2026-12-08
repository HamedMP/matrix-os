import { useState } from "react";
import { storeErrorCopy, type StoreInstallPlan } from "@matrix-os/contracts/store";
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
  if (state.kind === "sent") return <p role="status" className="mxs-banner">Request sent. An admin at {plan.org.name} will see it, and you'll get a notification when they decide.</p>;
  return (
    <section aria-labelledby="mxs-org-ask" className="mxs-form">
      <h3 id="mxs-org-ask" className="mxs-dialog__heading">{plan.org.name} approves public apps first</h3>
      <p className="mxs-muted">Ask {plan.org.name} to approve {plan.name}. The admin will see it can: {plan.permissions.length ? plan.permissions.map(p => `${p.serviceName} (${p.actions.join(", ").replace(/_/g, " ")})`).join("; ") : "use only its own tables"}.</p>
      <label className="mxs-field">Why you need it <span className="mxs-muted">{reason.length} of 280</span>
        <textarea value={reason} maxLength={280} rows={3} onChange={event => setReason(event.target.value)} />
      </label>
      {state.kind === "error" ? <p className="mxs-inline-error" role="alert">{storeErrorCopy(state.code)}</p> : null}
      <div className="mxs-dialog__actions"><Button variant="primary" size="sm" disabled={state.kind === "sending"} onClick={send}>Ask {plan.org.name} to approve {plan.name}</Button></div>
    </section>
  );
}
