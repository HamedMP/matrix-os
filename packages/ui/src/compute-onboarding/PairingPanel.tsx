import { useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import { PairingCodeSchema, type PendingEnrollment, type Readiness } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Status } from "../studio/primitives/Status.js";

const CHECK_STATUS = { pending: "none", running: "working", ok: "done", failed: "failed" } as const;

function gb(bytes: number): string {
  return `${Math.round(bytes / 1e9)} GB`;
}

function ApprovalCard({ pending, busy, onDecide }: { pending: PendingEnrollment; busy: boolean; onDecide: (decision: "approve" | "deny") => void }) {
  return (
    <div className="sx-body" data-testid="pairing-approval">
      <span className="sx-card-title">{pending.hostname}</span>
      <span className="sx-meta">{pending.os} · {pending.arch} · {gb(pending.ramBytes)} RAM · {gb(pending.diskFreeBytes)} free · uid {pending.uid}</span>
      <span className="sx-meta sx-mono">{pending.fingerprint}</span>
      <span className="sx-meta">{pending.transport} · from {pending.ipPrefix}</span>
      <div className="sx-row-actions">
        <Button tone="studio" size="sm" disabled={busy} onClick={() => onDecide("approve")}>Approve</Button>
        <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onDecide("deny")}>Deny</Button>
      </div>
    </div>
  );
}

/** Pairing (Figma 87.2): enter the code the machine shows, check the fingerprint, approve, then readiness checks. */
export function PairingPanel({ client }: { client: ComputeNodesClient }) {
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<PendingEnrollment | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const userCode = code.trim().toUpperCase();
  const valid = PairingCodeSchema.safeParse(userCode).success;

  const fail = (message: string) => (cause: unknown) => {
    console.warn("[compute] pairing failed", cause instanceof Error ? cause.name : "UnknownError");
    setError(message);
  };
  const lookup = () => {
    setBusy(true);
    setError(null);
    client.enrollments.lookup({ userCode }).then(setPending, fail("Code not found or expired. Run matrix join --qr again.")).finally(() => setBusy(false));
  };
  const decide = (decision: "approve" | "deny") => {
    if (!pending) return;
    setBusy(true);
    client.enrollments.decide({ userCode: pending.userCode, decision })
      .then((result) => (result.nodeId ? client.readiness({ nodeId: result.nodeId }).then(setReadiness) : setPending(null)))
      .catch(fail("Couldn't finish pairing. Nothing was added."))
      .finally(() => setBusy(false));
  };

  return (
    <section className="sx-card" aria-label="Pair a computer" data-testid="pairing">
      <h2 className="sx-section-title">Pair a computer</h2>
      {pending ? null : (
        <div className="sx-list-row">
          <Input tone="studio" aria-label="Pairing code" placeholder="K7M4-P9Q2" value={code} onChange={(event) => setCode(event.target.value)} maxLength={9} />
          <Button tone="studio" size="sm" disabled={!valid || busy} onClick={lookup}>Continue</Button>
        </div>
      )}
      {pending && !readiness ? <ApprovalCard pending={pending} busy={busy} onDecide={decide} /> : null}
      {readiness ? (
        <ol className="sx-list" aria-label="Readiness checks">
          {readiness.checks.map((check) => <li key={check.id} className="sx-list-row"><Status status={CHECK_STATUS[check.state]} /><span>{check.label}</span></li>)}
        </ol>
      ) : null}
      {error ? <p role="alert" className="sx-meta">{error}</p> : null}
    </section>
  );
}
