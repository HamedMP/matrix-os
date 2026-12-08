import { useCallback, useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { DELETE_CONFIRMATION, type MyNameRequest } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";
import { DiscoveryClientError } from "../client/discovery-client.js";
import type { RespondentTransport } from "./transport.js";

/** After Share: thanks, any "show your name?" requests (78.7c), and Withdraw (R43). */
export function AfterShare({ transport, label, shared }: { transport: RespondentTransport; label: string; shared: boolean }) {
  const [requests, setRequests] = useState<MyNameRequest[]>([]);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const items = await transport.nameRequests(signal);
      if (!signal?.aborted) setRequests(items);
    } catch (cause: unknown) {
      if (!signal?.aborted) console.warn("[discover] name requests unavailable", cause instanceof Error ? cause.name : "UnknownError");
    }
  }, [transport]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const decide = async (id: string, decision: "revealed" | "declined") => {
    try {
      await transport.decideName(id, decision);
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  };

  if (withdrawn) {
    return <section className="mdisc-card mdisc-consent"><h2>Withdrawn</h2><p className="mdisc-muted">Your answers were removed from the programme, and the findings were recounted without them.</p></section>;
  }
  return (
    <div className="mdisc-respond">
      <section className="mdisc-card mdisc-consent" aria-live="polite">
        <CheckCircle2 size={28} aria-hidden="true" className="mdisc-success-icon" />
        <h2>{shared ? "Shared. Thank you." : "This interview is closed."}</h2>
        <p className="mdisc-muted">{shared ? `Your answers now count toward the programme as “${label}” unless you chose to show your name.` : "Nothing more to do here."}</p>
        {shared ? <button type="button" className="mdisc-link" onClick={() => setWithdrawing(true)}>Withdraw my answers</button> : null}
      </section>
      {requests.length ? (
        <section className="mdisc-card">
          <h3>Requests to show your name</h3>
          <p className="mdisc-muted">No is fine and needs no reason. You can change your answer later.</p>
          <ul className="mdisc-name-requests">
            {requests.map((r) => (
              <li key={r.id}>
                <div><strong>“{r.statement}”</strong><p className="mdisc-muted">{r.interviewTitle} · Why: {r.reason}</p></div>
                <div className="mdisc-name-actions">
                  <button type="button" className="mdisc-button" aria-pressed={r.status === "declined"} onClick={() => void decide(r.id, "declined")}>No</button>
                  <button type="button" className="mdisc-button mdisc-button-dark" aria-pressed={r.status === "revealed"} onClick={() => void decide(r.id, "revealed")}>Show my name</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {withdrawing ? <WithdrawDialog onCancel={() => setWithdrawing(false)} onConfirm={async (confirm) => {
        try {
          await transport.withdraw(confirm);
          setWithdrawn(true);
        } catch (cause: unknown) {
          setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
        } finally {
          setWithdrawing(false);
        }
      }} /> : null}
    </div>
  );
}

function WithdrawDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: (confirm: string) => Promise<void> }) {
  const [confirm, setConfirm] = useState("");
  return (
    <Dialog open onClose={onCancel} aria-label="Withdraw my answers" className="mdisc-dialog">
      <form onSubmit={(e) => { e.preventDefault(); void onConfirm(confirm); }}>
        <DialogTitle>Withdraw your answers?</DialogTitle>
        <p className="mdisc-muted">Your transcript, quotes and answers in this programme are deleted, and findings are recounted. This cannot be undone. Type {DELETE_CONFIRMATION} to confirm.</p>
        <label className="mdisc-field"><span>Confirmation</span><input value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Type DELETE to confirm" /></label>
        <DialogFooter>
          <button type="button" className="mdisc-button" onClick={onCancel}>Keep my answers</button>
          <button type="submit" className="mdisc-button mdisc-button-danger" disabled={confirm !== DELETE_CONFIRMATION}>Withdraw</button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
