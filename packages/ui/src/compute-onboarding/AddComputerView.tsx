import { useEffect, useEffectEvent, useState } from "react";
import type { ComputeNodesClient } from "@matrix-os/client";
import { PairingCodeSchema, type InstallCommandRequest, type PendingEnrollment } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { DEFAULT_INSTALL_REQUEST, INSTALL_OPTIONS_HINT, OS_OPTIONS, PREFLIGHT_CHECKS, pushViaSshCommand } from "./compute-model.js";
import { DetailsToggle, PageHero } from "./PageHero.js";

/** How often the wizard asks whether its code was claimed by a machine. */
export const CLAIM_POLL_MS = 3000;

function writeClipboard(text: string, onDone: () => void) {
  if (!navigator.clipboard) return;
  navigator.clipboard.writeText(text).then(onDone, (cause: unknown) => {
    console.warn("[compute] copy failed", cause instanceof Error ? cause.name : "UnknownError");
  });
}

/** Waits for a machine to run the command with this code, then hands its enrollment to pairing. */
function useClaimWatch(client: ComputeNodesClient, userCode: string | null, onClaimed: (pending: PendingEnrollment) => void) {
  const claimed = useEffectEvent(onClaimed);
  useEffect(() => {
    if (!userCode) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = () => {
      client.enrollments.lookup({ userCode }, { signal: controller.signal }).then(
        (pending) => { if (!controller.signal.aborted && pending.status === "pending") claimed(pending); else if (!controller.signal.aborted) timer = setTimeout(poll, CLAIM_POLL_MS); },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          // Expected until the machine runs the command; anything else retries on the same cadence.
          console.debug("[compute] code not claimed yet", cause instanceof Error ? cause.name : "UnknownError");
          timer = setTimeout(poll, CLAIM_POLL_MS);
        },
      );
    };
    timer = setTimeout(poll, CLAIM_POLL_MS);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [client, userCode]);
}

function EnterCode({ client, onPending }: { client: ComputeNodesClient; onPending: (pending: PendingEnrollment) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userCode = code.trim().toUpperCase();
  const valid = PairingCodeSchema.safeParse(userCode).success;
  const lookup = () => {
    setBusy(true);
    setError(null);
    client.enrollments.lookup({ userCode }).then(onPending, (cause: unknown) => {
      console.warn("[compute] code lookup failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("Code not found or expired. Run matrix join --qr again.");
    }).finally(() => setBusy(false));
  };
  return (
    <div className="cx-stack" data-testid="enter-code">
      <div className="cx-actions">
        <Input tone="studio" aria-label="Pairing code" placeholder="K7M4-P9Q2" value={code} onChange={(event) => setCode(event.target.value)} maxLength={9} />
        <Button tone="studio" size="sm" disabled={!valid || busy} onClick={lookup}>Continue</Button>
      </div>
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
    </div>
  );
}

/** Figma 87.1 / 87.10: OS, install mode, connection, the one-line command and pre-flight checks. */
export function AddComputerView({ client, crumbs, onPending, embedded = false }: {
  client: ComputeNodesClient;
  crumbs?: readonly string[];
  /** A machine claimed the code (or the owner typed one): show its approval card. */
  onPending: (pending: PendingEnrollment) => void;
  embedded?: boolean;
}) {
  const [request, setRequest] = useState<InstallCommandRequest>(DEFAULT_INSTALL_REQUEST);
  const [copied, setCopied] = useState(false);
  const [viaSsh, setViaSsh] = useState(false);
  const [entering, setEntering] = useState(false);
  const [details, setDetails] = useState(false);
  const command = useSectionResource((signal) => client.installCommand(request, { signal }), JSON.stringify(request));
  const patch = (next: Partial<InstallCommandRequest>) => { setCopied(false); setRequest((prev) => ({ ...prev, ...next })); };
  useClaimWatch(client, command.data?.userCode ?? null, onPending);

  const line = command.data ? (viaSsh ? pushViaSshCommand(command.data.userCode, request) : command.data.command) : null;

  return (
    <div className="cx-page" data-embedded={embedded ? "true" : undefined} data-testid="add-computer">
      <PageHero crumbs={crumbs} title="Add a computer" subtitle="Linux, Mac, Windows, or Pi." />
      <div className="cx-grid-4" role="radiogroup" aria-label="Operating system">
        {OS_OPTIONS.map((option) => (
          <button key={option.id} type="button" role="radio" aria-checked={request.os === option.id} className="cx-choice" data-variant="os" onClick={() => patch({ os: option.id })}>
            <span className="cx-card-title">{option.label}</span>
            <span className="cx-meta">{option.detail}</span>
          </button>
        ))}
      </div>
      <div className="cx-columns">
        <div className="cx-stack">
          <section className="cx-card" aria-label="Install mode">
            <div className="cx-card-head"><h2 className="cx-card-title">1. Install mode</h2><Pill tone="done">Recommended</Pill></div>
            <div className="cx-stack cx-stack-tight" role="radiogroup" aria-label="Install mode">
              <button type="button" role="radio" aria-checked={request.footprint === "lightweight"} className="cx-choice" data-variant="mode" onClick={() => patch({ footprint: "lightweight" })}>
                <span className="cx-card-head"><span className="cx-radio" aria-hidden /><span className="cx-card-title">Compute node</span><Pill tone="done">Free</Pill><Pill>No root</Pill><InfoTip label="Installs matrix-node + herdr-core in ~/.local/bin" /></span>
                <span className="cx-meta">Static Rust binary · 512 MB+ RAM.</span>
              </button>
              <button type="button" role="radio" aria-checked={request.footprint === "full"} className="cx-choice" data-variant="mode" onClick={() => patch({ footprint: "full" })}>
                <span className="cx-card-head"><span className="cx-radio" aria-hidden /><span className="cx-card-title">Full host</span><Pill>4 GB+ · root · 3 free</Pill><InfoTip label="Runs the whole Matrix OS: gateway, shell and Postgres. Counts toward the 3 included full hosts." /></span>
                <span className="cx-meta">Primary OS with gateway and Postgres.</span>
              </button>
            </div>
            <div className="cx-actions">
              <label className="cx-check"><input type="checkbox" checked={request.browserSidecar} onChange={(event) => patch({ browserSidecar: event.target.checked })} />Browser sidecar</label>
              <label className="cx-check"><input type="checkbox" checked={request.keepAwake} onChange={(event) => patch({ keepAwake: event.target.checked })} />Keep awake</label>
              <InfoTip label="Keep awake holds sleep off only while on AC power. Browser sidecar needs 2 GB+ RAM." />
            </div>
          </section>
          <section className="cx-card" aria-label="Run command" data-testid="install-command">
            <div className="cx-card-head"><h2 className="cx-card-title">2. Run command</h2><Pill>SHA-256 verified</Pill><InfoTip label="The installer checks its SHA-256 and signature before it writes anything. The code is single-use and expires in 15 minutes." /></div>
            {line ? (
              <pre className="cx-code"><span className="cx-code-line">$ {line}</span><span className="cx-code-hint">{INSTALL_OPTIONS_HINT}</span></pre>
            ) : null}
            {!command.data && command.status === "error" ? <SectionError title="Command unavailable" onRetry={command.reload} /> : null}
            {!command.data && command.status === "loading" ? <SectionLoading slow={command.slow} label="Loading command" rows={1} /> : null}
            <div className="cx-actions">
              <Button tone="studio" size="sm" disabled={!line} onClick={() => line && writeClipboard(line, () => setCopied(true))}>{copied ? "Copied" : "Copy"}</Button>
              <Button tone="studio" variant="secondary" size="sm" aria-pressed={viaSsh} disabled={!command.data} onClick={() => { setCopied(false); setViaSsh((value) => !value); }}>{viaSsh ? "Run on the machine" : "Push via SSH"}</Button>
              <Button tone="studio" variant="secondary" size="sm" aria-pressed={entering} onClick={() => setEntering((value) => !value)}>Show QR</Button>
            </div>
            {entering ? (
              <>
                <p className="cx-meta">On the machine, run <code className="cx-mono">matrix join --qr</code>, then scan it in Matrix mobile or type its code here.</p>
                <EnterCode client={client} onPending={onPending} />
              </>
            ) : null}
          </section>
        </div>
        <div className="cx-stack">
          <section className="cx-card" aria-label="Connection">
            <h2 className="cx-card-title">3. Connection</h2>
            <p className="cx-meta">No open ports needed.</p>
            <div className="cx-stack cx-stack-tight" role="radiogroup" aria-label="Connection">
              <button type="button" role="radio" aria-checked={request.transport === "tailscale"} className="cx-choice" data-variant="link" onClick={() => patch({ transport: "tailscale" })}>
                <span className="cx-card-head"><span className="cx-radio" aria-hidden /><span className="cx-card-title">Tailscale</span></span>
                <span className="cx-meta">Works behind NAT and from phones.</span>
              </button>
              <button type="button" role="radio" aria-checked={request.transport === "ssh"} className="cx-choice" data-variant="link" onClick={() => patch({ transport: "ssh" })}>
                <span className="cx-card-head"><span className="cx-radio" aria-hidden /><span className="cx-card-title">SSH</span></span>
                <span className="cx-meta">Uses ~/.ssh/config · verifies host key.</span>
              </button>
            </div>
          </section>
          <section className="cx-card" data-tone="muted" aria-label="Pre-flight checks">
            <h2 className="cx-card-title">Pre-flight checks</h2>
            <ul className="cx-checklist">{PREFLIGHT_CHECKS.map((check) => <li key={check}>✓ {check}</li>)}</ul>
            {details ? <p className="cx-meta">The installer runs every check before it writes a file. If one fails it stops, says why, and changes nothing. Add --dry-run to see each step first.</p> : null}
            <DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} />
          </section>
        </div>
      </div>
    </div>
  );
}
