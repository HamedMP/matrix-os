import { useState } from "react";
import { ShieldCheck, Sparkles } from "lucide-react";
import type { SetupImportClient } from "@matrix-os/client";
import type { ConflictChoice, ImportRun } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { SettingsSegmented } from "../settings/SettingsSegmented.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionHeader } from "../studio/shell/SectionHeader.js";
import { InfoTip, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

const CHOICES: ReadonlyArray<{ id: ConflictChoice; label: string }> = [{ id: "keep_both", label: "Keep both" }, { id: "replace", label: "Replace" }, { id: "skip", label: "Skip" }];

/** Import preview (Figma 87.6, 87.11): what comes over, conflicts, stripped secrets and the opt-in Vault hand-off. */
export function ImportPreview({ run, busy, onApply }: { run: ImportRun; busy: boolean; onApply: (choices: Record<string, ConflictChoice>, vaultHandoff: boolean) => void }) {
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  const [vault, setVault] = useState(false);
  const stripped = run.items.reduce((sum, item) => sum + item.secretsStripped, 0);
  return (
    <section className="sx-body" aria-label="Import preview" data-testid="import-preview">
      <SectionHeader label="Preview" count={run.items.length} actions={<InfoTip label="Originals stay untouched. Undo any item later." />} />
      <ul className="sx-list">
        {run.items.map((item) => (
          <li key={item.id} className="sx-card" data-dim={item.rejected ? "true" : undefined}>
            <div className="sx-list-row">
              <span className="sx-card-title">{item.label}</span>
              <span className="sx-meta">{item.source}</span>
              <span className="sx-spacer" />
              {item.rejected ? <Pill tone="failed">Rejected</Pill> : null}
              {item.secretsStripped > 0 ? <Pill tone="info">{item.secretsStripped} secrets stripped</Pill> : null}
            </div>
            {item.rejected ? <span className="sx-meta">{item.rejected}</span> : null}
            {item.conflict ? (
              <SettingsSegmented label={`Conflict for ${item.label}`} value={choices[item.id] ?? "keep_both"} options={CHOICES}
                onChange={(choice) => setChoices((prev) => ({ ...prev, [item.id]: choice }))} />
            ) : null}
          </li>
        ))}
      </ul>
      {stripped > 0 ? <p className="sx-meta"><ShieldCheck aria-hidden size={12} /> {stripped} inline secrets stripped, never copied in clear</p> : null}
      {run.keychainKeys > 0 ? (
        <div className="sx-card sx-list-row">
          <span>Move {run.keychainKeys} Keychain keys into Matrix Vault</span>
          <span className="sx-spacer" />
          <Switch label="Move Keychain keys into Matrix Vault" checked={vault} onCheckedChange={setVault} />
        </div>
      ) : null}
      <div className="sx-row-actions"><Button tone="studio" size="sm" disabled={busy} onClick={() => onApply(choices, vault)}>Import</Button></div>
    </section>
  );
}

/** Importing and done (Figma 87.7): counts and per-item Undo. Never "0 imported" shown as success. */
export function ImportProgress({ run, busy, onUndo }: { run: ImportRun; busy: boolean; onUndo: (itemId: string) => void }) {
  const { imported, skipped, failed } = run.counts;
  return (
    <section className="sx-body" aria-label="Import" data-testid="import-progress">
      <p role="status" className="sx-card-title">{imported === 0 && failed > 0 ? "Nothing imported" : `Imported ${imported}, skipped ${skipped}, failed ${failed}`}</p>
      {run.pausedReason ? <div className="sx-banner" role="status">{run.pausedReason}</div> : null}
      <ul className="sx-list">
        {run.items.map((item) => (
          <li key={item.id} className="sx-list-row">
            <Pill tone={item.status === "imported" ? "done" : item.status === "failed" ? "failed" : "neutral"}>{item.status}</Pill>
            <span>{item.label}</span>
            {item.error ? <span className="sx-meta">{item.error}</span> : null}
            <span className="sx-spacer" />
            {item.status === "imported" ? <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => onUndo(item.id)}>Undo</Button> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Welcome Report (Figma 87.8, 87.12): insights from the imported history, or Retry insights. */
export function WelcomeReportCard({ client, runId }: { client: SetupImportClient; runId: string }) {
  const report = useSectionResource((signal) => client.runs.welcomeReport({ runId }, { signal }), `welcome:${runId}`);
  if (!report.data) return <SectionLoading slow={report.slow} label="Loading Welcome Report" />;
  if (report.data.status !== "ready") {
    return <EmptyState icon={Sparkles} title="Your setup is imported" description={report.data.status === "pending" ? "Insights are still running." : "Insights need 10+ sessions."}
      actions={<Button tone="studio" variant="secondary" size="sm" onClick={report.reload}>Retry insights</Button>} />;
  }
  const data = report.data;
  return (
    <section className="sx-body" aria-label="Welcome Report" data-testid="welcome-report">
      <SectionHeader label="Welcome Report" />
      <div className="sx-grid">
        <div className="sx-card"><span className="sx-stat-label">Sessions</span><span className="sx-stat-value">{data.sessions.toLocaleString("en-US")}</span></div>
        <div className="sx-card"><span className="sx-stat-label">Active hours</span><span className="sx-stat-value">{data.activeHours}</span></div>
        <div className="sx-card"><span className="sx-stat-label">Est. API value</span><span className="sx-stat-value">{data.estimatedApiValueMinor === null ? "—" : `$${Math.round(data.estimatedApiValueMinor / 100).toLocaleString("en-US")}`}</span></div>
        <div className="sx-card"><span className="sx-stat-label">Cache hits</span><span className="sx-stat-value">{data.cacheHitPct === null ? "—" : `${data.cacheHitPct}%`}</span></div>
      </div>
      <ul className="sx-list">{data.findings.map((finding) => <li key={finding} className="sx-meta">{finding}</li>)}</ul>
      {data.academySeeded ? <Pill tone="info">Matrix Academy skill profile seeded</Pill> : null}
    </section>
  );
}
