import { useState, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronRight, Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { Button } from "../Button.js";
import { SettingsSegmented } from "../settings/SettingsSegmented.js";
import { Switch } from "../studio/primitives/Switch.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { computerAccessLine, preapprovalLine } from "./format.js";

export interface AgentAccessSettingsProps {
  client: BrowserRunsClient;
  /** Its own "Browser · Agent access" header; off under Settings › Browser's tabs, which title the page. */
  heading?: boolean;
}

/** Figma 84.16 "Details ▸" disclosure built on Radix Collapsible (no native <details> arrow). */
function DetailsDisclosure({ children }: { children: ReactNode }) {
  return (
    <Collapsible.Root className="bu-details-toggle">
      <Collapsible.Trigger type="button" className="bu-details-trigger">
        <span>Details</span>
        <ChevronRight className="bu-details-chevron" aria-hidden strokeWidth={1.75} />
      </Collapsible.Trigger>
      <Collapsible.Content className="bu-details-content">{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}

/**
 * Settings › Browser › Agent access (Figma 84.16): which computers agents may browse on, when they ask
 * you, the routine pre-approvals, and the fixed egress rules in plain words. Owner session only; every
 * write replaces local state only after the server confirms.
 */
export function AgentAccessSettings({ client, heading = true }: AgentAccessSettingsProps) {
  const access = useSectionResource((signal) => client.agentAccess.list({ signal }), "access:list");
  const preapprovals = useSectionResource((signal) => client.preapprovals.list({ signal }), "preapprovals:list");
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const write = (key: string, run: () => Promise<unknown>, reload: () => void) => {
    setSaving(key);
    setError(null);
    run().then(
      () => reload(),
      (cause: unknown) => {
        console.warn("[browser-runs] settings write failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Couldn't save. Nothing changed.");
        reload();
      },
    ).finally(() => setSaving(null));
  };

  if (access.status === "loading" && !access.data) return <SectionLoading slow={access.slow} label="Loading agent access" />;
  if (!access.data) return <SectionError title="Agent access unavailable" onRetry={access.reload} />;
  const { computers, mode } = access.data;
  const groups = preapprovals.data?.groups ?? [];

  return (
    <section className="bu-settings st-root ph-no-capture" aria-label="Agent access" data-testid="browser-agent-access">
      {heading ? (
        <header>
          <h2 className="sx-title">Browser</h2>
          <span className="sx-subtitle">Agent access</span>
        </header>
      ) : null}
      {error ? <p role="alert" className="bu-caption">{error}</p> : null}

      <div className="bu-card">
        <h3>Agents may use the browser on</h3>
        <p className="bu-settings-sub">Owner-only per computer.</p>
        {computers.length === 0 ? (
          <EmptyState icon={Globe} align="start" title="No computers yet" description="Add a computer to let agents browse on it." />
        ) : computers.map((row) => (
          <div key={row.computerId} className="bu-settings-row">
            <span>{row.computerName ?? row.computerId}</span>
            <span>{computerAccessLine(row)}</span>
            <Switch label={`Agents can use the browser on ${row.computerName ?? row.computerId}`} checked={row.state === "allowed"} disabled={saving !== null}
              onCheckedChange={(on) => write(`access:${row.computerId}`, () => client.agentAccess.set({
                computerId: row.computerId, state: on ? "allowed" : "denied", mode: row.mode, baseRevision: row.revision,
              }), access.reload)} />
          </div>
        ))}
      </div>

      <div className="bu-card">
        <h3>When agents ask you</h3>
        <SettingsSegmented label="When agents ask you" value={mode}
          options={[{ id: "risky", label: "Before risky steps" }, { id: "every_action", label: "Before every action" }]}
          onChange={(next) => { if (saving === null && next !== mode) write("mode", () => client.agentAccess.setMode({ mode: next }), access.reload); }} />
        <p className="bu-settings-sub">Purchases always ask · secrets never typed.</p>
        <DetailsDisclosure>
          <p>Risky steps are sign-ins, purchases, form submits, sends, downloads and deletes. Sign-ins and codes are always yours to enter.</p>
        </DetailsDisclosure>
      </div>

      <div className="bu-card">
        <h3>Routine pre-approvals</h3>
        <p className="bu-settings-sub">From routines · revoke anytime.</p>
        {preapprovals.status === "error" && !preapprovals.data ? <SectionError title="Pre-approvals unavailable" onRetry={preapprovals.reload} /> : null}
        {preapprovals.data && groups.length === 0 ? <span className="bu-caption">No routine is pre-approved.</span> : null}
        {groups.map((group) => (
          <div key={`${group.rabbitId}:${group.routineId}`} className="bu-settings-row">
            <span>{group.rabbitName} · {group.routineName}</span>
            <span>{preapprovalLine(group)}</span>
            <Button tone="studio" size="sm" variant="ghost" disabled={saving !== null}
              onClick={() => write(`revoke:${group.routineId}`, () => client.preapprovals.revoke({ rabbitId: group.rabbitId, routineId: group.routineId }), preapprovals.reload)}>
              Revoke
            </Button>
          </div>
        ))}
      </div>

      <div className="bu-card">
        <h3>Where agents can't go</h3>
        <p className="bu-settings-sub">Fixed egress rules.</p>
        <span className="bu-caption">Blocks private networks, local services, non-web ports · 50 conn/s.</span>
        <DetailsDisclosure>
          <p>Only http and https. Private, link-local and metadata addresses, localhost and Matrix system ports are always blocked, and every redirect is checked again.</p>
        </DetailsDisclosure>
      </div>
    </section>
  );
}
