import { useState } from "react";
import { Download } from "lucide-react";
import type { SetupImportClient } from "@matrix-os/client";
import type { ConflictChoice, ImportRun, ScanResult } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading, SectionPage } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ImportPreview, ImportProgress, WelcomeReportCard } from "./ImportSteps.js";

function scanTotals(scan: ScanResult): string {
  const found = scan.tools.filter((tool) => tool.found);
  const sum = (key: "sessions" | "skills" | "mcps") => found.reduce((total, tool) => total + tool.counts[key], 0);
  return `${found.length} tools · ${sum("sessions").toLocaleString("en-US")} sessions · ${sum("skills")} skills · ${sum("mcps")} MCPs`;
}

function DetectStep({ scan, onPreview, onRescan, busy }: { scan: ScanResult; onPreview: () => void; onRescan: () => void; busy: boolean }) {
  const found = scan.tools.filter((tool) => tool.found);
  if (found.length === 0) return <EmptyState icon={Download} title="No tools found" description={`Nothing to import on ${scan.computerName}.`} actions={<Button tone="studio" variant="secondary" size="sm" onClick={onRescan}>Re-scan</Button>} />;
  return (
    <>
      <div className="sx-grid">
        {scan.tools.map((tool) => (
          <div key={tool.source} className="sx-card" data-dim={tool.found ? undefined : "true"} data-testid="detected-tool">
            <span className="sx-card-title">{tool.label}</span>
            <span className="sx-meta">{tool.found ? [tool.counts.sessions && `${tool.counts.sessions} sessions`, tool.counts.skills && `${tool.counts.skills} skills`, tool.counts.mcps && `${tool.counts.mcps} MCPs`, tool.counts.livePanes && `${tool.counts.livePanes} live panes`].filter(Boolean).join(" · ") : "Not found"}</span>
            <span className="sx-meta sx-mono">{tool.paths[0]}</span>
          </div>
        ))}
      </div>
      <div className="sx-list-row">
        <span className="sx-meta">{scanTotals(scan)}</span>
        <span className="sx-spacer" />
        <Button tone="studio" variant="secondary" size="sm" onClick={onRescan}>Re-scan</Button>
        <Button tone="studio" size="sm" disabled={busy} onClick={onPreview}>Preview</Button>
      </div>
    </>
  );
}

/** Settings › Bring your setup (Figma 87.5-87.8): detect, preview, import with undo, then the Welcome Report. */
export function BringYourSetupView({ client, computerId }: { client: SetupImportClient; computerId: string }) {
  const scan = useSectionResource((signal) => client.scan({ computerId }, { signal }), `scan:${computerId}`);
  const [run, setRun] = useState<ImportRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const step = (write: () => Promise<ImportRun>) => {
    setBusy(true);
    setError(null);
    write().then(setRun, (cause: unknown) => {
      console.warn("[setup-import] step failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("That didn't go through. Nothing changed.");
    }).finally(() => setBusy(false));
  };
  const preview = () => scan.data && step(() => client.runs.create({ computerId, sources: scan.data!.tools.filter((tool) => tool.found).map((tool) => tool.source) }));
  const apply = (choices: Record<string, ConflictChoice>, vaultHandoff: boolean) => run && step(() => client.runs.apply({ runId: run.id, choices, vaultHandoff, baseRevision: run.revision }));
  const undo = (itemId: string) => run && step(() => client.runs.undoItem({ runId: run.id, itemId }));

  let body;
  if (!scan.data) body = scan.status === "error" ? <SectionError title="Scan unavailable" onRetry={scan.reload} /> : <SectionLoading slow={scan.slow} label="Scanning" />;
  else if (!run) body = <DetectStep scan={scan.data} busy={busy} onPreview={preview} onRescan={scan.reload} />;
  else if (run.status === "preview") body = <ImportPreview run={run} busy={busy} onApply={apply} />;
  else body = <><ImportProgress run={run} busy={busy} onUndo={undo} /><WelcomeReportCard client={client} runId={run.id} /></>;

  return (
    <SectionPage icon={Download} title="Bring your setup" subtitle={scan.data ? `Scanning ${scan.data.computerName}` : undefined} info="Detects agent tools on your computers. Originals stay untouched." testId="bring-your-setup">
      {error ? <p role="alert" className="sx-meta">{error}</p> : null}
      {body}
    </SectionPage>
  );
}
