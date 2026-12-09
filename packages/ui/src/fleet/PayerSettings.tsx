import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { OrganizationPayer, OrganizationPayerKind } from "@matrix-os/contracts";
import { Badge } from "../Badge.js";
import { Button } from "../Button.js";
import { TeamClientError, type TeamClient } from "../team/team-client.js";
import { payerOptions, payerStatus } from "./payer-model.js";

/**
 * Frame 23.6 "Who pays" (3123:72169), spec 2789 R-46. "This month" and "Invoices" belong to
 * WS-15 billing and join this page when `billing.organizationAccount` exists.
 */

const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const FALLBACK: Record<string, string> = {
  forbidden: "You can't change who pays for this organization.",
  conflict: "Changed elsewhere",
  unavailable: "Billing is unavailable. Try again.",
};

function errorCopy(error: unknown): string {
  if (error instanceof TeamClientError) return error.safeMessage ?? FALLBACK[error.kind] ?? "Couldn't save · Retry";
  return "Couldn't save · Retry";
}

function usePayer(client: TeamClient, organizationId: string) {
  const [payer, setPayer] = useState<OrganizationPayer | "loading" | "failed">("loading");
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one platform read per org; a stale response is dropped.
  useEffect(() => {
    let active = true;
    client.fleet.payer.get(organizationId).then((next) => { if (active) setPayer(next); }, (error: unknown) => {
      console.warn("[fleet] payer unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setPayer("failed");
    });
    return () => { active = false; };
  }, [client, organizationId]);
  return [payer, setPayer] as const;
}

export function PayerSettings({ client, organizationId, organizationName, fdeOrganizationName, fdeBadge }: {
  client: TeamClient;
  organizationId: string;
  organizationName: string;
  fdeOrganizationName?: string;
  fdeBadge?: string;
}) {
  const [payer, setPayer] = usePayer(client, organizationId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  const run = useCallback((action: () => Promise<OrganizationPayer>) => {
    setBusy(true);
    setError(null);
    action().then(setPayer, (failure: unknown) => {
      console.warn("[fleet] payer change failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(errorCopy(failure));
      // The server may have moved on (another admin decided); show its current state.
      client.fleet.payer.get(organizationId).then(setPayer, (reload: unknown) => {
        console.warn("[fleet] payer reload failed", reload instanceof Error ? reload.name : "UnknownError");
      });
    }).then(() => setBusy(false), () => setBusy(false));
  }, [client, organizationId, setPayer]);

  if (payer === "loading") return <p role="status" style={{ padding: 24, ...muted }}>Loading…</p>;
  if (payer === "failed") return <p role="alert" style={{ padding: 24 }}>Couldn't load who pays for {organizationName}.</p>;

  const options = payerOptions(payer, { organizationName, ...(fdeOrganizationName ? { fdeOrganizationName } : {}) });
  const status = payerStatus(payer, { organizationName, now });
  const choose = (kind: OrganizationPayerKind) => run(() => client.fleet.payer.requestChange(organizationId, { kind, revision: payer.revision }));
  const decide = (decision: "approve" | "deny") => run(() => client.fleet.payer.decide(organizationId, { decision, revision: payer.revision }));

  return (
    <section style={{ maxWidth: 700, margin: "0 auto", padding: "32px 24px", display: "grid", gap: 12 }}>
      <header style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h1 style={{ fontSize: 16, margin: 0 }}>{organizationName}</h1>
        {fdeBadge ? <Badge>{fdeBadge}</Badge> : null}
      </header>
      <div>
        <h2 style={{ fontSize: 14, margin: "8px 0 2px" }}>Who pays</h2>
        <p style={{ ...muted, margin: 0 }}>{status.hint}</p>
      </div>
      <div role="radiogroup" aria-label="Who pays" style={{ border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", overflow: "hidden" }}>
        {options.map((option, index) => {
          const selectable = status.canChoose && !option.current && !busy;
          return (
            <button
              key={option.kind}
              type="button"
              role="radio"
              aria-checked={option.current}
              disabled={!selectable}
              onClick={() => choose(option.kind)}
              style={{
                display: "grid", gridTemplateColumns: "1fr auto", gap: 2, width: "100%", textAlign: "left", padding: "12px 16px",
                border: 0, borderTop: index === 0 ? 0 : "1px solid var(--matrix-border)", font: "inherit", color: "inherit",
                background: option.current ? "var(--matrix-muted)" : "transparent", cursor: selectable ? "pointer" : "default",
              }}
            >
              <span style={{ fontSize: 13 }}>{option.label}</span>
              <span>{option.current ? <Badge variant="success">Current</Badge> : option.pending ? <Badge variant="warning">Waiting for approval</Badge> : null}</span>
              <span style={muted}>{option.description}</span>
            </button>
          );
        })}
      </div>
      {status.pendingLine ? (
        <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, flex: 1 }}>{status.pendingLine}</span>
          {status.canDecide ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => decide("deny")}>Deny</Button>
              <Button size="sm" disabled={busy} onClick={() => decide("approve")}>Approve</Button>
            </>
          ) : null}
        </div>
      ) : null}
      {payer.billingAvailable ? null : <p style={muted}>Billing changes aren't available yet. A request can still wait for approval.</p>}
      {error ? <p role="alert" style={{ fontSize: 13, color: "var(--matrix-destructive)" }}>{error}</p> : null}
    </section>
  );
}
