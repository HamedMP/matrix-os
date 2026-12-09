import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { MatrixClientError, type ComputeNodesClient } from "@matrix-os/client";
import { READINESS_CHECKS, type PendingEnrollment, type Readiness, type ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { READINESS_TITLES, expiresIn, handshakePill, hostIdentityLines, readinessPill, readinessSettled } from "./compute-model.js";
import { NetworkConsent, type NetworkChoice } from "./NetworkConsent.js";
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

/** After the first minute, readiness is checked this often (every Nth tick). */
export const READINESS_SLOW_MS = 10_000;

/** Polls readiness after approval until every check settles: every 1.5 s for a minute, then every 10 s. */
function useReadiness(client: ComputeNodesClient, nodeId: string | null): { readiness: Readiness | null; timedOut: boolean } {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!nodeId) return undefined;
    const controller = new AbortController();
    const started = Date.now();
    let inFlight = false;
    let lastPoll = 0;
    const poll = () => {
      if (inFlight) return;
      const now = Date.now();
      if (now - started >= READINESS_DEADLINE_MS) {
        setTimedOut(true);
        if (now - lastPoll < READINESS_SLOW_MS) return;
      }
      lastPoll = now;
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

function ApprovalCard({ pending, left, decided, busy, error, onReviewNetwork, onDecide, onBack }: {
  pending: PendingEnrollment;
  left: string;
  decided: boolean;
  busy: boolean;
  error: string | null;
  onReviewNetwork?: () => void;
  onDecide: (decision: "approve" | "deny") => void;
  onBack: () => void;
}) {
  const handshake = handshakePill(pending);
  return (
    <section className="cx-card" aria-label="Approve this computer" data-testid="pairing-approval">
      <div className="cx-card-head">
        <Pill tone={handshake.tone}>{handshake.label}</Pill>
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
      {left === "Expired" && !decided ? (
        <div className="cx-actions" role="status">
          <span className="cx-meta">This code expired. Run <code className="cx-mono">matrix join --qr</code> again, or get a new code.</span>
          <Button tone="studio" size="sm" onClick={onBack}>Get a new code</Button>
        </div>
      ) : null}
      <div className="cx-actions">
        {decided || left === "Expired" ? null : (
          <>
            <Button tone="studio" size="sm" disabled={busy} onClick={onReviewNetwork ?? (() => onDecide("approve"))}>{onReviewNetwork ? "Review network" : "Approve"}</Button>
            <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={() => onDecide("deny")}>Deny</Button>
          </>
        )}
        <span className="cx-spacer" />
        <Button tone="studio" variant="ghost" size="sm" onClick={onBack}>Back</Button>
      </div>
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
    </section>
  );
}

function ReadinessCard({ pending, checks, slow, importHint, done, stalled }: {
  pending: PendingEnrollment;
  checks: readonly ReadinessCheck[];
  slow: boolean;
  importHint: ImportHint | null;
  done: { failed: boolean; onDone: () => void } | null;
  /** Past a minute without settling: the way on, while checks continue every 10 s. */
  stalled: { onFixes?: () => void; onComputers: () => void } | null;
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
      {slow ? <p role="status" className="cx-meta">Taking longer than a minute. Still checking every 10 s; you can leave this page.</p> : null}
      {stalled ? (
        <div className="cx-actions">
          {stalled.onFixes ? <Button tone="studio" variant="secondary" size="sm" onClick={stalled.onFixes}>See fixes</Button> : null}
          <Button tone="studio" variant="secondary" size="sm" onClick={stalled.onComputers}>Go to Computers</Button>
        </div>
      ) : null}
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
export function PairingPanel({ client, pending, crumbs, onDone, onFixes, onBack, onStartSsh, loadImportHint, embedded = false }: {
  client: ComputeNodesClient;
  pending: PendingEnrollment;
  crumbs?: readonly string[];
  onDone: (nodeId: string) => void;
  /** Diagnostics for this machine (87.4). */
  onFixes?: (nodeId: string) => void;
  onBack: () => void;
  onStartSsh?: () => void;
  /** Bring your setup's scan of the new machine; stable identity, called once per approval. */
  loadImportHint?: (nodeId: string, signal: AbortSignal) => Promise<ImportHint | null>;
  embedded?: boolean;
}) {
  const [reviewNetwork, setReviewNetwork] = useState(false);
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

  const hasOffer = pending.transport === "tailscale" && pending.networkMode === "matrix_headscale";
  const decide = (decision: "approve" | "deny", choice?: NetworkChoice) => {
    setBusy(true);
    setError(null);
    const userCode = pending.userCode;
    const request = decision === "approve" && choice === "matrix" && hasOffer
      ? { userCode, decision, networkMode: "matrix_headscale" as const } : { userCode, decision };
    client.enrollments.decide(request).then((result) => {
      if (result.status === "denied" && choice === "ssh" && onStartSsh) return onStartSsh();
      if (decision === "deny" || !result.nodeId) onBack();
      else setNodeId(result.nodeId);
    }, (cause: unknown) => {
      console.warn("[compute] pairing decision failed", cause instanceof Error ? cause.name : "UnknownError");
      setError(cause instanceof MatrixClientError && cause.code === "conflict" && choice === "own"
        ? "Pairing was refused. If the computer requested the Matrix network, choose it here or use a new pairing code for your own Tailscale."
        : "Couldn’t confirm the request. Check the pairing status on the computer.");
    }).finally(() => setBusy(false));
  };

  if (reviewNetwork && hasOffer && !nodeId) {
    return <NetworkConsent pending={pending} crumbs={crumbs} embedded={embedded} busy={busy} expired={left === "Expired"} error={error}
      canStartSsh={Boolean(onStartSsh)} clearError={() => setError(null)}
      onBack={() => { setReviewNetwork(false); setError(null); }}
      onConfirm={choice => decide(choice === "ssh" ? "deny" : "approve", choice)} />;
  }

  return (
    <div className="cx-page ph-no-capture" data-embedded={embedded ? "true" : undefined} data-testid="pairing">
      <PageHero crumbs={crumbs} title={nodeId && settled && !failed ? `${pending.hostname} is ready` : `Pairing ${pending.hostname}…`} subtitle="Verify the code matches your terminal." />
      <div className="cx-columns" data-layout="pairing">
        <ApprovalCard pending={pending} left={left} decided={nodeId !== null} busy={busy} error={error} onReviewNetwork={hasOffer ? () => { setError(null); setReviewNetwork(true); } : undefined} onDecide={decide} onBack={onBack} />
        <ReadinessCard pending={pending} checks={checks} slow={timedOut && !settled} importHint={importHint}
          done={nodeId && settled ? { failed, onDone: () => onDone(nodeId) } : null}
          stalled={nodeId && timedOut && !settled ? { onFixes: onFixes ? () => onFixes(nodeId) : undefined, onComputers: () => onDone(nodeId) } : null} />
      </div>
    </div>
  );
}
