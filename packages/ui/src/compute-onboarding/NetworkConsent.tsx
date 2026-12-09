import { useId, useState } from "react";
import { Terminal } from "lucide-react";
import type { PendingEnrollment } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { PageHero } from "./PageHero.js";

const choices = [
  { id: "matrix", name: "Matrix network", detail: "Use the private network managed by Matrix.", action: "Approve Matrix network" },
  { id: "own", name: "My own Tailscale", detail: "Use your Tailscale account.", action: "Approve pairing" },
  { id: "ssh", name: "SSH only", detail: "Use SSH without joining a private network.", action: "Start SSH pairing" },
] as const;
export type NetworkChoice = typeof choices[number]["id"];

export function NetworkConsent({ pending, crumbs, embedded, busy, expired, error, canStartSsh, clearError, onBack, onConfirm }: {
  pending: PendingEnrollment;
  crumbs?: readonly string[];
  embedded?: boolean;
  busy: boolean;
  expired: boolean;
  error: string | null;
  canStartSsh: boolean;
  clearError: () => void;
  onBack: () => void;
  onConfirm: (choice: NetworkChoice) => void;
}) {
  const name = useId();
  const [selected, setSelected] = useState<(typeof choices)[number]>(choices[0]);
  const ssh = selected.id === "ssh";
  const command = selected.id === "own" ? "matrix-node tailscale on --own-account" : "matrix-node tailscale on";
  return (
    <div className="cx-page ph-no-capture" data-embedded={embedded ? "true" : undefined}>
      <PageHero crumbs={crumbs} title="Join your private network" subtitle={pending.hostname + " · " + pending.userCode + " · Confirm network setup in the terminal before anything downloads or joins."} />
      <div className="cx-columns" data-layout="network">
        <section className="cx-card" aria-label="Network approval">
          <fieldset className="cx-network-options" disabled={busy}>
            <legend className="cx-meta">Network</legend>
            {choices.filter(option => option.id !== "ssh" || canStartSsh).map(option => (
              <label className="cx-network-option" key={option.id}>
                <input type="radio" name={name} checked={selected.id === option.id} onChange={() => { clearError(); setSelected(option); }} />
                <span className="cx-name"><span className="cx-card-title">{option.name}</span><span className="cx-meta">{option.detail}</span></span>
                {option.id === "matrix" ? <Pill tone="info">Recommended</Pill> : null}
              </label>
            ))}
          </fieldset>
          <div className="cx-stack cx-stack-xs" aria-live="polite">
            <h2 className="cx-card-title">{ssh ? "A new pairing code" : "What you’re approving"}</h2>
            <p className="cx-meta">{ssh ? "This declines the current request and opens a new SSH pairing for this computer."
              : selected.id === "own" ? "Pair this computer using your own Tailscale connection."
              : "Allow this computer to request a short-lived key to join your Matrix network."}</p>
          </div>
          {ssh ? null : <div className="cx-stack cx-stack-tight">
            <div className="cx-name"><h2 className="cx-card-title">Tailscale setup</h2>
              <p className="cx-meta">{pending.os === "macos" ? "Use Tailscale installed on your Mac." : "Use installed Tailscale. On supported Linux computers, matrix-node can download a checksum-verified copy in user space."}</p>
            </div>
            <div className="cx-name"><h2 className="cx-card-title">Connects to</h2>
              <p className="cx-meta">{selected.name}. Its access rules govern which devices can reach this computer.</p>
            </div>
          </div>}
          {expired ? <p role="status" className="cx-meta">Pairing code expired. Start a new pairing on the computer.</p> : null}
          {error ? <p role="alert" className="cx-network-error cx-meta">{error}</p> : null}
          <div className="cx-actions"><InfoTip label="Studio approves pairing. The computer shows its local setup plan before it downloads Tailscale or joins a network." /><span className="cx-spacer" />
            <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={onBack}>Back</Button>
            <Button tone="studio" size="sm" disabled={expired || busy} onClick={() => onConfirm(selected.id)}>{selected.action}</Button>
          </div>
        </section>
        <section className="cx-card" aria-label="Terminal plan">
          <h2 className="cx-card-head cx-card-title"><Terminal size={16} aria-hidden />On {pending.hostname}</h2>
          {ssh ? <p className="cx-meta">Run the new SSH pairing command from Add a computer.</p> : <>
            <code className="cx-code">$ {command}</code>
            <p className="cx-meta">After pairing, run this command to review the setup and confirm before joining.</p>
          </>}
        </section>
      </div>
    </div>
  );
}
