import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import { READINESS_CHECKS, type PendingEnrollment, type Readiness, type ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { READINESS_TITLES, expiresIn, hostIdentityLines, readinessPill, readinessSettled } from "./compute-model.js";
import { DetailsToggle, PageHero } from "./PageHero.js";

export const READINESS_POLL_MS = 1500;
/** Spec 2798 §3.3: five checks, 60 s in total. */
export const READINESS_DEADLINE_MS = 60_000;

const WAITING: ReadinessCheck[] = READINESS_CHECKS.map((id) => ({ id, label: READINESS_TITLES[id], state: "pending", detail: null }));

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Polls readiness after approval until every check settles or the 60 s budget runs out. */
function useReadiness(client: ComputeNodesClient, nodeId: string | null): { readiness: Readiness | null; timedOut: boolean } {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!nodeId) return undefined;
    const controller = new AbortController();
    const started = Date.now();
    let inFlight = false;
    const poll = () => {
      if (inFlight) return;
      if (Date.now() - started >= READINESS_DEADLINE_MS) {
        clearInterval(timer);
        setTimedOut(true);
        return;
      }
      inFlight = true;
      client.readiness({ nodeId }, { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        setReadiness(result);
        if (readinessSettled(result.checks)) clearInterval(timer);
      }, (cause: unknown) => {
        if (!controller.signal.aborted) console.warn("[compute] readiness failed", cause instanceof Error ? cause.name : "UnknownError");
      }).finally(() => { inFlight = false; });
    };
    const timer = setInterval(poll, READINESS_POLL_MS);
    poll();
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [client, nodeId]);
  return { readiness, timedOut };
}

export interface ImportHint {
  /** "Found Claude Code (312) and tmux (2 live)." */
  text: string;
  onImport: () => void;
}

/** Once the machine is approved, asks (once) whether it has agent tools worth importing. */
function useImportHint(nodeId: string | null, load?: (nodeId: string, signal: AbortSignal) => Promise<ImportHint | null>): ImportHint | null {
  const [hint, setHint] = useState<ImportHint | null>(null);
  useEffect(() => {
    if (!nodeId || !load) return undefined;
    const controller = new AbortController();
    load(nodeId, controller.signal).then((value) => { if (!controller.signal.aborted) setHint(value); }, (cause: unknown) => {
      if (!controller.signal.aborted) console.warn("[compute] import scan failed", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => controller.abort();
  }, [nodeId, load]);
  return hint;
}

function ApprovalCard({ pending, left, decided, busy, error, onDecide }: {
  pending: PendingEnrollment;
  left: string;
  decided: boolean;
  busy: boolean;
  error: string | null;
  onDecide: (decision: "approve" | "deny") => void;
}) {
  return (
    <section className="cx-card" aria-label="Approve this computer" data-testid="pairing-approval">
      <div className="cx-card-head">
        <Pill tone={pending.handshakeVerified ? "done" : "needs-you"}>{pending.handshakeVerified ? "Handshake verified" : "Handshake pending"}</Pill>
        <span className="cx-meta">{left === "Expired" ? "Expired" : `Expires in ${left}`}</span>
      </div>
      <div className="cx-code-box"><span className="cx-code-box-label">Pairing code</span><span className="cx-code-box-value">{pending.userCode}</span></div>
      <div className="cx-qr">
        <span className="cx-qr-tile" aria-hidden><Smartphone size={32} strokeWidth={1.5} /></span>
        <div><p className="cx-card-title">Approve on phone</p><p className="cx-meta">Open Matrix mobile › Computers.</p></div>
      </div>
      <div className="cx-identity">
        <div className="cx-card-head"><span className="cx-card-title">Host identity</span><InfoTip label={`Requested from ${pending.ipPrefix}. Compare the fingerprint with the one your terminal shows.`} /></div>
        {hostIdentityLines(pending).map((text, index) => <span key={text} className="cx-mono" data-tone={index === 3 ? "done" : undefined}>{text}</span>)}
      </div>
      {decided ? null : (
        <div className="cx-actions">
          <Button tone="studio" size="sm" disabled={busy || left === "Expired"} onClick={() => onDecide("approve")}>Approve</Button>
          <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onDecide("deny")}>Deny</Button>
        </div>
      )}
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
    </section>
  );
}

function ReadinessCard({ pending, checks, slow, importHint, done }: {
  pending: PendingEnrollment;
  checks: readonly ReadinessCheck[];
  slow: boolean;
  importHint: ImportHint | null;
  done: { failed: boolean; onDone: () => void } | null;
}) {
  const [details, setDetails] = useState(false);
  return (
    <section className="cx-card" aria-label="Readiness checks">
      <h2 className="cx-card-title">Readiness checks</h2>
      <ol className="cx-checklist" aria-label="Readiness checks">
        {checks.map((check, index) => {
          const pill = readinessPill(check.state);
          return (
            <li key={check.id} className="cx-row-card">
              <div><span className="cx-card-title">{index + 1}. {READINESS_TITLES[check.id]}</span>{check.detail ? <span className="cx-meta">{check.detail}</span> : null}</div>
              <Pill tone={pill.tone}>{pill.label}</Pill>
            </li>
          );
        })}
      </ol>
      {slow ? <p role="status" className="cx-meta">Checks are taking longer than a minute. The machine keeps trying; you can leave this page.</p> : null}
      {importHint ? (
        <div className="cx-card" data-tone="info" data-testid="import-hint">
          <div className="cx-card-head"><span>{importHint.text}</span><span className="cx-spacer" /><Button tone="studio" size="sm" onClick={importHint.onImport}>Import</Button></div>
        </div>
      ) : null}
      {details ? <p className="cx-meta">Matrix reaches the machine over {pending.transport === "ssh" ? "SSH with its pinned host key" : "Tailscale"}, runs agents as uid {pending.uid} only, and keeps sessions in herdr-core.</p> : null}
      <div className="cx-actions">
        <DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} />
        <span className="cx-spacer" />
        {done ? <Button tone="studio" size="sm" onClick={done.onDone}>{done.failed ? "See fixes" : "Done"}</Button> : null}
      </div>
    </section>
  );
}

/** Figma 87.2: the code, the host identity to compare, Approve / Deny, then the five readiness checks. */
export function PairingPanel({ client, pending, crumbs, onDone, onBack, loadImportHint, embedded = false }: {
  client: ComputeNodesClient;
  pending: PendingEnrollment;
  crumbs?: readonly string[];
  onDone: (nodeId: string) => void;
  onBack: () => void;
  /** Bring your setup's scan of the new machine; stable identity, called once per approval. */
  loadImportHint?: (nodeId: string, signal: AbortSignal) => Promise<ImportHint | null>;
  embedded?: boolean;
}) {
  const now = useNow(1000);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const importHint = useImportHint(nodeId, loadImportHint);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { readiness, timedOut } = useReadiness(client, nodeId);
  const checks = readiness?.checks ?? WAITING;
  const settled = readiness !== null && readinessSettled(readiness.checks);
  const failed = checks.some((check) => check.state === "failed");
  const left = expiresIn(pending.expiresAt, now);

  const decide = (decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    client.enrollments.decide({ userCode: pending.userCode, decision }).then((result) => {
      if (decision === "deny" || !result.nodeId) onBack();
      else setNodeId(result.nodeId);
    }, (cause: unknown) => {
      console.warn("[compute] pairing decision failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("Couldn't finish pairing. Nothing was added.");
    }).finally(() => setBusy(false));
  };

  return (
    <div className="cx-page" data-embedded={embedded ? "true" : undefined} data-testid="pairing">
      <PageHero crumbs={crumbs} title={nodeId && settled && !failed ? `${pending.hostname} is ready` : `Pairing ${pending.hostname}…`} subtitle="Verify the code matches your terminal." />
      <div className="cx-columns" data-layout="pairing">
        <ApprovalCard pending={pending} left={left} decided={nodeId !== null} busy={busy} error={error} onDecide={decide} />
        <ReadinessCard pending={pending} checks={checks} slow={timedOut && !settled} importHint={importHint}
          done={nodeId && settled ? { failed, onDone: () => onDone(nodeId) } : null} />
      </div>
    </div>
  );
}
