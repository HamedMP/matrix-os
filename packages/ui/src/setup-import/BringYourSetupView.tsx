import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { SetupImportClient } from "@matrix-os/client";
import type { ConflictChoice, DetectedTool, ImportRun, ImportSource, ScanResult, ScanTarget } from "@matrix-os/contracts/setup-import";
import { AgentLogo } from "../agent-logo.js";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { PageHero } from "../compute-onboarding/PageHero.js";
import { ImportProgressView } from "./ImportProgressView.js";
import { ReviewImport } from "./ReviewImport.js";
import { SOURCE_LOGO, defaultSelection, scanTotals } from "./setup-import-model.js";
import { WelcomeReportBody, WelcomeReportFallback, type WelcomeReportActions } from "./WelcomeReportView.js";

export const RUN_POLL_MS = 1500;

function ToolCard({ tool, picked, onToggle }: { tool: DetectedTool; picked: boolean; onToggle: () => void }) {
  const live = tool.counts.livePanes > 0;
  return (
    <div className="cx-card" data-emphasis={tool.found ? "strong" : undefined} data-dim={tool.found ? undefined : "true"} data-testid="detected-tool">
      <div className="cx-tool-head">
        {SOURCE_LOGO[tool.source] || tool.source !== "generic" ? <AgentLogo kind={SOURCE_LOGO[tool.source]} label={tool.label} size={18} /> : null}
        <label className="cx-check cx-card-title">
          <input type="checkbox" checked={tool.found && picked} disabled={!tool.found} onChange={onToggle} aria-label={`Import ${tool.label}`} />
          {tool.label}
        </label>
      </div>
      <p className="cx-tool-line" data-tone={live ? "live" : undefined}>{tool.found ? tool.highlights.join(" · ") : <span className="cx-meta">Not found</span>}</p>
      <p className="cx-tool-paths">{tool.paths.join(" · ")}</p>
    </div>
  );
}

function DetectStep({ scan, picked, onToggle, onPreview, onRescan, busy }: {
  scan: ScanResult;
  picked: ReadonlySet<ImportSource>;
  onToggle: (source: ImportSource) => void;
  onPreview: () => void;
  onRescan: () => void;
  busy: boolean;
}) {
  const found = scan.tools.filter((tool) => tool.found && tool.source !== "generic");
  if (found.length === 0) return <EmptyState icon={Download} title="No tools found" description={`Nothing to import on ${scan.computerName}.`} actions={<Button tone="studio" variant="secondary" size="sm" onClick={onRescan}>Re-scan</Button>} />;
  const tools = scan.tools.filter((tool) => tool.source !== "generic");
  return (
    <>
      <div className="cx-grid-3">
        {scan.tools.map((tool) => <ToolCard key={tool.source} tool={tool} picked={picked.has(tool.source)} onToggle={() => onToggle(tool.source)} />)}
      </div>
      <div className="cx-actions">
        <span className="cx-card-title cx-meta">{scanTotals(tools, picked)}</span>
        <span className="cx-spacer" />
        <Button tone="studio" variant="secondary" size="sm" onClick={onRescan}>Re-scan</Button>
        <Button tone="studio" size="sm" disabled={busy || found.every((tool) => !picked.has(tool.source))} onClick={onPreview}>Preview</Button>
      </div>
    </>
  );
}

/** Re-reads a running import until it stops; aborted on unmount or when the run changes. */
function useRunPolling(client: SetupImportClient, run: ImportRun | null, onRun: (run: ImportRun) => void) {
  const id = run?.id ?? null;
  const running = run?.status === "running";
  const revision = run?.revision ?? 0;
  useEffect(() => {
    if (!id || !running) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.runs.get({ runId: id }, { signal: controller.signal }).then((next) => { if (!controller.signal.aborted) onRun(next); }, (cause: unknown) => {
        if (!controller.signal.aborted) console.warn("[setup-import] progress read failed", cause instanceof Error ? cause.name : "UnknownError");
      });
    }, RUN_POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // A new revision schedules the next read; a failed read stops until the owner acts.
  }, [client, id, running, revision, onRun]);
}

export interface BringYourSetupViewProps extends Omit<WelcomeReportActions, "onUndo"> {
  client: SetupImportClient;
  computerId: string;
  showCrumbs?: boolean;
  /** Opens a folder picker for "Generic / any agent"; the chip is disabled without it. */
  onPickFolder?: () => void;
  onBackground?: () => void;
  embedded?: boolean;
}

/** Section 87.5-87.8: detect → review → import with undo → Welcome Report. Nothing imports before Import. */
export function BringYourSetupView({ client, computerId: initialComputer, showCrumbs = true, onPickFolder, onBackground, embedded = false, ...actions }: BringYourSetupViewProps) {
  const [run, setRun] = useState<ImportRun | null>(null);
  const [showReport, setShowReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useRunPolling(client, run, setRun);
  const crumbs = (trail: string[]) => (showCrumbs ? trail : undefined);

  const step = (write: () => Promise<ImportRun>) => {
    setBusy(true);
    setError(null);
    write().then(setRun, (cause: unknown) => {
      console.warn("[setup-import] step failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("That didn't go through. Nothing changed.");
    }).finally(() => setBusy(false));
  };
  const apply = (choices: Record<string, ConflictChoice>, vaultHandoff: boolean) => run && step(() => client.runs.apply({ runId: run.id, choices, vaultHandoff, baseRevision: run.revision }));
  const control = (action: "pause" | "resume" | "cancel" | "skip_insights") => run && step(() => client.runs.control({ runId: run.id, action, baseRevision: run.revision }));
  // One undo at a time: each changes the run's revision.
  const undo = (itemIds: string[]) => run && step(() => itemIds.reduce<Promise<ImportRun>>(
    (previous, itemId) => previous.then(() => client.runs.undoItem({ runId: run.id, itemId })), Promise.resolve(run),
  ));

  let page;
  if (!run) {
    page = <DetectPage client={client} initialComputer={initialComputer} crumbs={crumbs(["Settings", "Bring your setup"])} busy={busy} onPickFolder={onPickFolder}
      onPreview={(computerId, sources) => step(() => client.runs.create({ computerId, sources }))} />;
  } else if (run.status === "preview") {
    page = <><PageHero crumbs={crumbs(["Bring your setup", "Preview"])} title="Review import" subtitle="Undoable per item. Originals stay untouched." />
      <ReviewImport run={run} busy={busy} onBack={() => setRun(null)} onApply={apply} /></>;
  } else if (showReport) {
    page = <ReportPage client={client} runId={run.id} crumbs={crumbs(["Bring your setup", "Welcome report"])} actions={{ ...actions, onUndo: () => setShowReport(false) }} />;
  } else {
    const active = run.status === "running" || run.status === "paused";
    page = <><PageHero crumbs={crumbs(["Bring your setup", "Importing"])} title={active ? "Importing setup…" : "Setup imported"} subtitle="Streaming to ~/history/ on Main." />
      <ImportProgressView run={run} busy={busy} onUndo={undo} onControl={control} onBackground={onBackground} onReport={() => setShowReport(true)} /></>;
  }

  return (
    <div className="cx-page" data-embedded={embedded ? "true" : undefined} data-testid="bring-your-setup">
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
      {page}
    </div>
  );
}

function TargetChips({ targets, computerId, onSelect, onPickFolder }: { targets: readonly ScanTarget[]; computerId: string; onSelect: (computerId: string) => void; onPickFolder?: () => void }) {
  return (
    <div className="cx-actions" role="group" aria-label="Scan computer">
      <span className="cx-meta">Scan computer:</span>
      {targets.map((target) => {
        const selected = target.computerId === computerId;
        const count = target.toolsFound === null ? "" : ` · ${target.toolsFound} ${target.toolsFound === 1 ? "tool" : "tools"}${selected ? " found" : ""}`;
        return <button key={target.computerId} type="button" className="cx-chip" aria-pressed={selected} onClick={() => onSelect(target.computerId)}>{target.computerName}{count}</button>;
      })}
      <button type="button" className="cx-chip" disabled={!onPickFolder} onClick={onPickFolder}>Pick folder…</button>
      <InfoTip label="Any agent with transcripts on disk: drop a .jsonl file or a folder." />
    </div>
  );
}

/** 87.5: pick a computer, see what it has, choose what to bring. */
function DetectPage({ client, initialComputer, crumbs, busy, onPickFolder, onPreview }: {
  client: SetupImportClient;
  initialComputer: string;
  crumbs?: string[];
  busy: boolean;
  onPickFolder?: () => void;
  onPreview: (computerId: string, sources: ImportSource[]) => void;
}) {
  const [computerId, setComputerId] = useState(initialComputer);
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set());
  const targets = useSectionResource((signal) => client.targets({ signal }), "scan-targets");
  const scan = useSectionResource((signal) => client.scan({ computerId }, { signal }), `scan:${computerId}`);
  const picked = new Set(scan.data ? defaultSelection(scan.data).filter((source) => !unpicked.has(source)) : []);
  const toggle = (source: ImportSource) => setUnpicked((prev) => {
    const next = new Set(prev);
    if (next.has(source)) next.delete(source); else next.add(source);
    return next;
  });
  const select = (next: string) => { setUnpicked(new Set()); setComputerId(next); };
  return (
    <>
      <PageHero crumbs={crumbs} title="Bring your setup" subtitle="Detect tools on your computers. Originals stay untouched." info="Scans run on that computer and read counts only. No file leaves it until you press Import." />
      <TargetChips targets={targets.data ?? []} computerId={computerId} onSelect={select} onPickFolder={onPickFolder} />
      {scan.data ? <DetectStep scan={scan.data} picked={picked} onToggle={toggle} busy={busy} onPreview={() => onPreview(computerId, [...picked])} onRescan={scan.reload} /> : null}
      {!scan.data && scan.status === "error" ? <SectionError title="Scan unavailable" onRetry={scan.reload} /> : null}
      {!scan.data && scan.status !== "error" ? <SectionLoading slow={scan.slow} label="Scanning" /> : null}
    </>
  );
}

/** 87.8: the Welcome Report, or why it is not ready yet. */
function ReportPage({ client, runId, crumbs, actions }: { client: SetupImportClient; runId: string; crumbs?: string[]; actions: WelcomeReportActions }) {
  const report = useSectionResource((signal) => client.runs.welcomeReport({ runId }, { signal }), `welcome:${runId}`);
  const ready = report.data?.status === "ready" ? report.data : null;
  return (
    <>
      <PageHero crumbs={crumbs} title="Your coding history" subtitle={ready ? `${ready.sessions.toLocaleString("en-US")} sessions analyzed locally on Main computer.` : "Analyzed locally on Main computer."} />
      {ready ? <WelcomeReportBody report={ready} actions={actions} /> : <WelcomeReportFallback report={report.data} slow={report.slow} onRetry={report.reload} onUndo={actions.onUndo} />}
    </>
  );
}
