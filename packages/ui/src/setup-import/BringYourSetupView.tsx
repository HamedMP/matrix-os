import { useEffect, useState, type ReactNode } from "react";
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
import "./setup-import.css";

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
      <div className="cx-grid-3 setup-import-tools">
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

/** Longest wait between progress reads after failures. */
export const RUN_POLL_MAX_MS = 15_000;

/**
 * Re-reads a running import until it stops. A failed read is retried with backoff (1.5 s, 3 s, 6 s … 15 s);
 * after two in a row the page says it is reconnecting and offers Retry. Aborted on unmount.
 */
function useRunPolling(client: SetupImportClient, run: ImportRun | null, onRun: (run: ImportRun) => void): { reconnecting: boolean; retry: () => void } {
  const id = run?.id ?? null;
  const running = run?.status === "running";
  const [failures, setFailures] = useState(0);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!id || !running) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.runs.get({ runId: id }, { signal: controller.signal }).then((next) => {
        if (controller.signal.aborted) return;
        setFailures(0);
        setReads((value) => value + 1);
        onRun(next);
      }, (cause: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[setup-import] progress read failed", cause instanceof Error ? cause.name : "UnknownError");
        setFailures((value) => value + 1);
      });
    }, Math.min(RUN_POLL_MS * 2 ** failures, RUN_POLL_MAX_MS));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, id, running, failures, reads, onRun]);
  return { reconnecting: running && failures >= 2, retry: () => { setFailures(0); setReads((value) => value + 1); } };
}

export interface SetupImportRunLocation {
  runId: string;
  showReport: boolean;
}

export interface BringYourSetupViewProps extends Omit<WelcomeReportActions, "onUndo"> {
  client: SetupImportClient;
  /** A server scan target id; omitted, the first computer the server can scan is used (Studio ids are not scan ids). */
  computerId?: string;
  showCrumbs?: boolean;
  /** Opens a folder picker for "Generic / any agent"; the chip is disabled without it. */
  onPickFolder?: () => void;
  onBackground?: () => void;
  embedded?: boolean;
  initialWorkflow?: { run: ImportRun; showReport: boolean };
  onRememberRun?: (location: SetupImportRunLocation | null) => void;
}

/** The importing page's title says what happened, never "imported" for a cancel or a failure. */
const RUN_TITLE: Record<ImportRun["status"], string> = {
  preview: "Review import", running: "Importing setup…", paused: "Import paused", completed: "Setup imported",
  partial: "Import partly finished", cancelled: "Import cancelled", failed: "Import failed",
};

/** Section 87.5-87.8: detect → review → import with undo → Welcome Report. Nothing imports before Import. */
export function BringYourSetupView({ client, computerId: initialComputer, showCrumbs = true, onPickFolder, onBackground, embedded, initialWorkflow, onRememberRun, ...actions }: BringYourSetupViewProps) {
  const [run, setRun] = useState<ImportRun | null>(initialWorkflow?.run ?? null);
  const [showReport, setShowReport] = useState(initialWorkflow?.showReport ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const polling = useRunPolling(client, run, setRun);
  const crumbs = (trail: string[]) => (showCrumbs ? trail : undefined);
  const startAgain = () => {
    onRememberRun?.(null);
    setRun(null);
    setShowReport(false);
  };
  const leaveRun = (returnToApp: (() => void) | undefined, report: boolean) => run && returnToApp ? () => {
    onRememberRun?.({ runId: run.id, showReport: report });
    returnToApp();
  } : undefined;

  const step = (write: () => Promise<ImportRun>) => {
    setBusy(true);
    setError(null);
    write().then(setRun, (cause: unknown) => {
      console.warn("[setup-import] step failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("That didn't go through. Nothing changed.");
    }).finally(() => setBusy(false));
  };
  const apply = (choices: Record<string, ConflictChoice>, vaultHandoff: boolean) => run && step(() => client.runs.apply({ runId: run.id, choices, vaultHandoff, baseRevision: run.revision }));
  // The shown revision may be behind (a missed progress read): read the latest before acting on it.
  const control = (action: "pause" | "resume" | "cancel" | "skip_insights") => run && step(async () => {
    const latest = await client.runs.get({ runId: run.id });
    return client.runs.control({ runId: run.id, action, baseRevision: latest.revision });
  });
  // One undo at a time (each changes the run's revision); every result is shown as it lands, so a
  // failure part-way reports exactly how many were undone.
  const undo = (itemIds: string[]) => {
    if (!run) return;
    setBusy(true);
    setError(null);
    let undone = 0;
    itemIds.reduce<Promise<void>>((previous, itemId) => previous.then(async () => {
      setRun(await client.runs.undoItem({ runId: run.id, itemId }));
      undone += 1;
    }), Promise.resolve()).catch((cause: unknown) => {
      console.warn("[setup-import] undo stopped", cause instanceof Error ? cause.name : "UnknownError");
      setError(undone === 0 ? "That didn't go through. Nothing changed." : `Undid ${undone} of ${itemIds.length}. Try the rest again.`);
      return client.runs.get({ runId: run.id }).then(setRun, (readError: unknown) => {
        console.warn("[setup-import] run reread failed", readError instanceof Error ? readError.name : "UnknownError");
      });
    }).finally(() => setBusy(false));
  };

  let page;
  if (!run) {
    page = <DetectPage client={client} initialComputer={initialComputer} crumbs={crumbs(["Settings", "Bring your setup"])} busy={busy} onPickFolder={onPickFolder}
      onPreview={(computerId, sources) => step(() => client.runs.create({ computerId, sources }))} />;
  } else if (run.status === "preview") {
    page = <><PageHero crumbs={crumbs(["Bring your setup", "Preview"])} title="Review import" subtitle="Undoable per item. Originals stay untouched." mascot={false} />
      <ReviewImport run={run} busy={busy} onBack={startAgain} onApply={apply} /></>;
  } else if (showReport) {
    page = <ReportPage client={client} runId={run.id} crumbs={crumbs(["Bring your setup", "Welcome report"])}
      actions={{ ...actions, onOpenStudio: leaveRun(actions.onOpenStudio, true), onUndo: () => setShowReport(false) }} />;
  } else {
    page = <><PageHero crumbs={crumbs(["Bring your setup", "Importing"])} title={RUN_TITLE[run.status]} subtitle="Streaming to ~/history/ on Main." />
      <ImportProgressView run={run} busy={busy} onUndo={undo} onControl={control} onBackground={leaveRun(onBackground, false)} onReport={() => setShowReport(true)}
        onStartAgain={startAgain} onRetry={() => step(() => client.runs.create({ computerId: run.computerId, sources: run.sources }))} /></>;
  }

  return (
    <SetupImportFrame embedded={embedded}>
      {error ? <p role="alert" className="cx-meta">{error}</p> : null}
      {polling.reconnecting ? (
        <div className="cx-actions" role="status"><span className="cx-meta">Reconnecting…</span><span className="cx-meta">Progress may be out of date.</span>
          <Button tone="studio" variant="secondary" size="sm" onClick={polling.retry}>Retry</Button></div>
      ) : null}
      {page}
    </SetupImportFrame>
  );
}

export function SetupImportFrame({ children, embedded }: { children: ReactNode; embedded?: boolean }) {
  return <div className="cx-page setup-import-page ph-no-capture" data-embedded={embedded ? "true" : undefined} data-testid="bring-your-setup">{children}</div>;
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
interface DetectProps {
  client: SetupImportClient;
  initialComputer?: string;
  crumbs?: string[];
  busy: boolean;
  onPickFolder?: () => void;
  onPreview: (computerId: string, sources: ImportSource[]) => void;
}

/** 87.5: the computers the server can scan come first, so the page never scans a computer it did not name. */
function DetectPage(props: DetectProps) {
  const targets = useSectionResource((signal) => props.client.targets({ signal }), "scan-targets");
  const list = targets.data;
  const first = props.initialComputer ?? list?.[0]?.computerId;
  return (
    <>
      <PageHero crumbs={props.crumbs} title="Bring your setup" subtitle="Detect tools on your computers. Originals stay untouched." info="Scans run on that computer and read counts only. No file leaves it until you press Import." />
      {list && first ? <DetectBody {...props} targets={list} initial={first} /> : null}
      {list && !first ? <EmptyState icon={Download} title="No computer to scan" description="Matrix can scan a computer once it is connected." /> : null}
      {!list && targets.status === "error" ? <SectionError title="Computers unavailable" onRetry={targets.reload} /> : null}
      {!list && targets.status !== "error" ? <SectionLoading slow={targets.slow} label="Loading computers" /> : null}
    </>
  );
}

function DetectBody({ client, targets, initial, busy, onPickFolder, onPreview }: DetectProps & { targets: readonly ScanTarget[]; initial: string }) {
  const [computerId, setComputerId] = useState(initial);
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set());
  const name = targets.find((target) => target.computerId === computerId)?.computerName ?? computerId;
  const scan = useSectionResource(async (signal) => {
    const result = await client.scan({ computerId }, { signal });
    if (result.computerId !== computerId) throw new Error("Scan result is for a different computer");
    return result;
  }, `scan:${computerId}`);
  const selectedScan = scan.data?.computerId === computerId ? scan.data : null;
  const picked = new Set(selectedScan ? defaultSelection(selectedScan).filter((source) => !unpicked.has(source)) : []);
  const toggle = (source: ImportSource) => setUnpicked((prev) => {
    const next = new Set(prev);
    if (next.has(source)) next.delete(source); else next.add(source);
    return next;
  });
  const select = (next: string) => { setUnpicked(new Set()); setComputerId(next); };
  return (
    <>
      <TargetChips targets={targets} computerId={computerId} onSelect={select} onPickFolder={onPickFolder} />
      {scan.status === "loading" ? <p className="cx-meta" role="note">Scanning {name}{computerId === initial ? ", where your Matrix runs." : "…"}</p> : null}
      {scan.status === "ready" && selectedScan && targets.length === 1 ? <p className="cx-meta" role="note">Tools were scanned on {name}, where your Matrix runs.</p> : null}
      {selectedScan ? <DetectStep scan={selectedScan} picked={picked} onToggle={toggle} busy={busy}
        onPreview={() => onPreview(selectedScan.computerId, [...picked])} onRescan={scan.reload} /> : null}
      {!selectedScan && scan.status === "error" ? <SectionError title="Scan unavailable" onRetry={scan.reload} /> : null}
      {!selectedScan && scan.status !== "error" ? <SectionLoading slow={scan.slow} label="Scanning" /> : null}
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
