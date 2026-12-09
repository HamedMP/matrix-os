import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserAgentAccess } from "@matrix-os/contracts/browser-runs";
import { Button } from "../Button.js";
import { SettingsSegmented } from "../settings/SettingsSegmented.js";
import { Switch } from "../studio/primitives/Switch.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

export interface AgentAccessSettingsProps {
  client: BrowserRunsClient;
  computerId: string;
  computerName: string;
}

/** Settings › Browser › Agent access (Figma 84.16): on/off, approval mode, windows and sign-ins, per computer. */
export function AgentAccessSettings({ client, computerId, computerName }: AgentAccessSettingsProps) {
  const access = useSectionResource((signal) => client.agentAccess.get({ computerId }, { signal }), `access:${computerId}`);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = (current: BrowserAgentAccess, patch: Pick<BrowserAgentAccess, "state" | "mode">) => {
    if (patch.state === "unset") return;
    setSaving(true);
    setError(null);
    client.agentAccess.set({ computerId, state: patch.state, mode: patch.mode, baseRevision: current.revision }).then(
      () => access.reload(),
      (cause: unknown) => {
        console.warn("[browser-runs] access write failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Couldn't save. Nothing changed.");
        access.reload();
      },
    ).finally(() => setSaving(false));
  };

  if (access.status === "loading" && !access.data) return <SectionLoading slow={access.slow} label="Loading agent access" />;
  if (!access.data) return <SectionError title="Agent access unavailable" onRetry={access.reload} />;
  const value = access.data;

  if (value.state === "unset") {
    return (
      <EmptyState icon={Globe} title="Agents haven't used the browser" description={`On ${computerName}`}
        actions={<Button tone="studio" size="sm" disabled={saving} onClick={() => save(value, { state: "allowed", mode: "risky" })}>Allow</Button>} />
    );
  }

  return (
    <section className="sx-body st-root" aria-label="Agent access" data-testid="browser-agent-access">
      {error ? <p role="alert" className="sx-meta">{error}</p> : null}
      <div className="sx-card">
        <div className="sx-list-row">
          <h3 className="sx-card-title">Agents can use the browser</h3>
          <InfoTip label="Agents use a separate Agents profile, never your own sign-ins." />
          <span className="sx-spacer" />
          <Switch label="Agents can use the browser" checked={value.state === "allowed"} disabled={saving}
            onCheckedChange={(on) => save(value, { state: on ? "allowed" : "denied", mode: value.mode })} />
        </div>
        <span className="sx-meta">{value.windowsInUse} of {value.windowCap} windows in use · {computerName}</span>
      </div>
      {value.state === "allowed" ? (
        <div className="sx-card">
          <h3 className="sx-card-title">Approval mode</h3>
          <SettingsSegmented label="Approval mode" value={value.mode}
            options={[{ id: "risky", label: "Ask before risky steps" }, { id: "every_action", label: "Ask before every action" }]}
            onChange={(mode) => { if (!saving) save(value, { state: value.state, mode }); }} />
        </div>
      ) : null}
      <div className="sx-card">
        <h3 className="sx-card-title">Sign-ins</h3>
        {value.signedInSites.length === 0
          ? <span className="sx-meta">No saved sign-ins</span>
          : <ul className="sx-list">{value.signedInSites.map((site) => <li key={site} className="sx-meta sx-mono">{site}</li>)}</ul>}
      </div>
    </section>
  );
}
