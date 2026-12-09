import { useState } from "react";
import { Server } from "lucide-react";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeOs, InstallCommandRequest } from "@matrix-os/contracts/compute-nodes";
import { Button } from "../Button.js";
import { SettingsSegmented } from "../settings/SettingsSegmented.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { InfoTip, SectionError, SectionLoading, SectionPage } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ComputeNodesList } from "./ComputeNodesList.js";
import { PairingPanel } from "./PairingPanel.js";

const OS_OPTIONS: ReadonlyArray<{ id: ComputeOs; label: string; detail: string }> = [
  { id: "linux", label: "Linux", detail: "x86_64 · arm64" },
  { id: "macos", label: "macOS", detail: "macOS 13+" },
  { id: "windows_wsl", label: "Windows", detail: "WSL2" },
  { id: "raspberry_pi", label: "Raspberry Pi", detail: "arm64 · 512 MB+" },
];
const PREFLIGHT = ["OS and arch", "No sudo needed", "Init detection", "RAM and disk", "No system writes without asking"];

/** Settings › Computers › Add (Figma 87.1-87.4): OS, install mode, connection, the one-line command, pairing and your computers. */
export function AddComputerView({ client }: { client: ComputeNodesClient }) {
  const [request, setRequest] = useState<InstallCommandRequest>({ os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true });
  const [copied, setCopied] = useState(false);
  const command = useSectionResource((signal) => client.installCommand(request, { signal }), JSON.stringify(request));
  const patch = (next: Partial<InstallCommandRequest>) => { setCopied(false); setRequest((prev) => ({ ...prev, ...next })); };

  const copy = () => {
    if (!command.data) return;
    navigator.clipboard?.writeText(command.data.command).then(() => setCopied(true), (cause: unknown) => {
      console.warn("[compute] copy failed", cause instanceof Error ? cause.name : "UnknownError");
    });
  };

  return (
    <SectionPage icon={Server} title="Add a computer" subtitle="Linux, Mac, Windows, or Pi." testId="add-computer">
      <div className="sx-grid" role="radiogroup" aria-label="Operating system">
        {OS_OPTIONS.map((option) => (
          <button key={option.id} type="button" role="radio" aria-checked={request.os === option.id} className="sx-card sx-choice"
            data-selected={request.os === option.id ? "true" : undefined} onClick={() => patch({ os: option.id })}>
            <span className="sx-card-title">{option.label}</span>
            <span className="sx-meta">{option.detail}</span>
          </button>
        ))}
      </div>
      <div className="sx-card">
        <div className="sx-list-row"><h2 className="sx-section-title">1. Install mode</h2><InfoTip label="Compute node installs matrix-node and the terminal engine in ~/.local/bin." /></div>
        <SettingsSegmented label="Install mode" value={request.footprint} options={[{ id: "lightweight", label: "Compute node" }, { id: "full", label: "Full host" }]} onChange={(footprint) => patch({ footprint })} />
        <span className="sx-meta">{request.footprint === "lightweight" ? "Static binary · 512 MB+ RAM · no root" : "4 GB+ · gateway and Postgres"}</span>
        <div className="sx-list-row">
          <span>Browser sidecar</span><Switch label="Browser sidecar" checked={request.browserSidecar} onCheckedChange={(browserSidecar) => patch({ browserSidecar })} />
          <span>Keep awake</span><Switch label="Keep awake" checked={request.keepAwake} onCheckedChange={(keepAwake) => patch({ keepAwake })} />
        </div>
      </div>
      <div className="sx-card">
        <h2 className="sx-section-title">2. Connection</h2>
        <SettingsSegmented label="Connection" value={request.transport} options={[{ id: "tailscale", label: "Tailscale" }, { id: "ssh", label: "SSH" }]} onChange={(transport) => patch({ transport })} />
        <span className="sx-meta">{request.transport === "tailscale" ? "Works behind NAT and from phones." : "Uses ~/.ssh/config · verifies the host key."}</span>
      </div>
      <div className="sx-card" data-testid="install-command">
        <div className="sx-list-row"><h2 className="sx-section-title">3. Run command</h2><Pill tone="done">SHA-256 verified</Pill></div>
        {command.data ? <pre className="sx-code">$ {command.data.command}</pre> : null}
        {!command.data && command.status === "error" ? <SectionError title="Command unavailable" onRetry={command.reload} /> : null}
        {!command.data && command.status === "loading" ? <SectionLoading slow={command.slow} label="Loading command" rows={1} /> : null}
        <div className="sx-row-actions">
          <Button tone="studio" size="sm" disabled={!command.data} onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
          <Button tone="studio" variant="secondary" size="sm" disabled>Push via SSH</Button>
          <Button tone="studio" variant="secondary" size="sm" disabled>Show QR</Button>
        </div>
        <ul className="sx-list" aria-label="Pre-flight checks">{PREFLIGHT.map((check) => <li key={check} className="sx-meta">✓ {check}</li>)}</ul>
      </div>
      <PairingPanel client={client} />
      <ComputeNodesList client={client} />
    </SectionPage>
  );
}
