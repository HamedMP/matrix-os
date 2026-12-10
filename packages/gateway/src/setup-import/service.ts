/**
 * Bring your setup on the owner's Main computer (spec 2798 §4.2). Scans read counts only; `apply` copies
 * the previewed tools' transcripts into `$MATRIX_HOME/history/<source>/` (never R2), deduplicated by
 * content hash, with a checkpoint after every batch. Nothing is copied before the owner presses Import.
 *
 * In this layer the import covers history transcripts from this computer. Skills, MCP servers and live
 * panes are listed by the scan but imported by later layers (WS-16 parsers, WS-1 live-pane adoption).
 */
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { basename, dirname, relative, sep } from "node:path";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import {
  ImportSourceSchema, type ImportRun, type ImportRunControlRequest, type ImportRunItem, type ImportSource, type ScanResult, type ScanTarget, type WelcomeReport,
} from "@matrix-os/contracts/setup-import";
import { hasSymlinkComponent } from "../app-files/paths.js";
import { resolveWithinHome } from "../path-security.js";
import { MAX_FILE_BYTES, readHistoryFile } from "./history-file.js";
import { isImportCredentialFile, redactImportTranscript } from "./redaction.js";
import { scanHome, type ScannedTool } from "./scanner.js";
import { SetupImportStore, SetupImportStoreError } from "./store.js";

export const LOCAL_COMPUTER_ID = "local";
export { MAX_FILE_BYTES } from "./history-file.js";
export const MAX_FILES_PER_RUN = 10_000;
export const MAX_ACTIVE_RUNS = 2;
const BATCH = 50;
const SCAN_CACHE_MAX = 16;
const SCAN_CACHE_TTL_MS = 30 * 60_000;
const MIN_SESSIONS_FOR_REPORT = 10;
const CHECKPOINT_PAUSE = "Import paused at a checkpoint. Resume picks up here.";
const decompressCodexRollout = promisify(zstdDecompress);

export class SetupImportError extends Error {
  constructor(readonly code: "not_found" | "conflict" | "unavailable" | "busy" | "invalid_request") {
    super(`Setup import ${code}`);
    this.name = "SetupImportError";
  }
}

interface CachedScan { at: number; tools: ScannedTool[] }

/** Publishes a complete file exclusively. A retry may recover an identical orphaned write. */
async function writeHistoryFile(target: string, bytes: Buffer): Promise<boolean> {
  const pending = `${target}.${randomUUID()}.tmp`;
  const file = await open(pending, "wx", 0o600);
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    try {
      await link(pending, target);
      return true;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return (await readHistoryFile(target, bytes.length))?.equals(bytes) ?? false;
    }
  } finally {
    await unlink(pending).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") console.warn("[setup-import] staging cleanup failed:", code ?? "unknown");
    });
  }
}

export interface SetupImportService {
  targets(ownerId: string): Promise<ScanTarget[]>;
  scan(ownerId: string, computerId: string): Promise<ScanResult>;
  createRun(ownerId: string, computerId: string, sources: ImportSource[]): Promise<ImportRun>;
  getRun(ownerId: string, runId: string): Promise<ImportRun>;
  apply(ownerId: string, input: { runId: string; baseRevision: number }): Promise<ImportRun>;
  undoItem(ownerId: string, runId: string, itemId: string): Promise<ImportRun>;
  control(ownerId: string, input: ImportRunControlRequest): Promise<ImportRun>;
  welcomeReport(ownerId: string, runId: string): Promise<WelcomeReport>;
  /** Waits for running imports to reach a checkpoint (gateway shutdown). */
  close(): Promise<void>;
}

export function createSetupImportService(deps: {
  store: SetupImportStore;
  /** The owner's home, where agent tools keep their data. */
  scanHome: string;
  /** `$MATRIX_HOME`, where imported history lands. */
  matrixHome: string;
  computerName?: string;
  now?: () => Date;
  scanner?: typeof scanHome;
}): SetupImportService {
  const now = deps.now ?? (() => new Date());
  const scanner = deps.scanner ?? scanHome;
  const scans = new Map<string, CachedScan>();
  const active = new Map<string, Promise<void>>();
  let closing = false;

  const cacheScan = (ownerId: string, tools: ScannedTool[]) => {
    scans.delete(ownerId);
    scans.set(ownerId, { at: Date.now(), tools });
    while (scans.size > SCAN_CACHE_MAX) scans.delete(scans.keys().next().value!);
  };
  const freshScan = async (ownerId: string): Promise<ScannedTool[]> => {
    const cached = scans.get(ownerId);
    if (cached && Date.now() - cached.at < SCAN_CACHE_TTL_MS) return cached.tools;
    const tools = await scanner(deps.scanHome);
    cacheScan(ownerId, tools);
    return tools;
  };

  async function copyOne(ownerId: string, run: ImportRun, item: ImportRunItem, path: string): Promise<"imported" | "duplicate" | "skipped"> {
    if (isImportCredentialFile(basename(path))) return "skipped";
    const source = resolveWithinHome(deps.scanHome, path);
    if (!source || await hasSymlinkComponent(deps.scanHome, relative(deps.scanHome, source).split(sep).join("/"))) return "skipped";
    const bytes = await readHistoryFile(source, MAX_FILE_BYTES);
    if (!bytes) return "skipped";
    // Keep the source digest stable across redactor versions and legacy imports.
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (await deps.store.isImported(ownerId, item.source, sha256)) return "duplicate";
    const compressed = item.source === "codex" && path.endsWith(".jsonl.zst");
    const transcript = compressed ? await decompressCodexRollout(bytes, { maxOutputLength: MAX_FILE_BYTES }) : bytes;
    const sanitized = redactImportTranscript(compressed ? path.slice(0, -".zst".length) : path, transcript);
    if (sanitized.length > MAX_FILE_BYTES) return "skipped";
    const target = resolveWithinHome(deps.matrixHome, `history/${item.source}/${sha256}.jsonl`);
    if (!target) return "skipped";
    await mkdir(dirname(target), { recursive: true });
    if (!await writeHistoryFile(target, sanitized)) return "skipped";
    const recorded = await deps.store.recordFile(ownerId, { runId: run.id, itemId: item.id, source: item.source, sha256, targetPath: target, bytes: sanitized.length });
    return recorded ? "imported" : "duplicate";
  }

  /** Streams every transcript item, saving progress each batch; stops at pause, cancel or shutdown. */
  async function execute(ownerId: string, runId: string): Promise<void> {
    let run = await deps.store.getRun(ownerId, runId);
    const tools = await freshScan(ownerId);
    for (const item of run.items) {
      if (item.kind !== "transcript_batch" || item.status !== "running") continue;
      const files = (tools.find((tool) => tool.source === item.source)?.transcriptFiles ?? []).slice(0, MAX_FILES_PER_RUN);
      const completedBeforeItem = Math.max(0, run.progress.done - (item.progress?.done ?? 0));
      let imported = 0;
      let duplicates = 0;
      let failed = 0;
      for (let index = 0; index < files.length; index += 1) {
        try {
          const outcome = await copyOne(ownerId, run, item, files[index]!);
          if (outcome === "imported") imported += 1; else if (outcome === "duplicate") duplicates += 1; else failed += 1;
        } catch (error: unknown) {
          failed += 1;
          console.warn("[setup-import] file skipped:", (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : "unknown"));
        }
        if ((index + 1) % BATCH === 0 || index === files.length - 1) {
          const latest = await deps.store.getRun(ownerId, runId);
          if (latest.status !== "running") return;
          const pauseAtCheckpoint = closing;
          const progress = {
            done: Math.min(latest.progress.total, Math.max(latest.progress.done, completedBeforeItem + index + 1)),
            total: latest.progress.total,
          };
          const items: ImportRunItem[] = latest.items.map((entry) => entry.id === item.id ? {
            ...entry,
            progress: {
              done: Math.min(files.length, Math.max(entry.progress?.done ?? 0, index + 1)),
              total: files.length, unit: "items", ratePerSec: null,
            },
          } : entry);
          run = await deps.store.saveRun(ownerId, latest.revision, {
            ...latest, progress, items, checkpointAt: now().toISOString(),
            status: pauseAtCheckpoint ? "paused" : "running",
            pausedReason: pauseAtCheckpoint ? CHECKPOINT_PAUSE : null,
            corruptLines: latest.corruptLines + (index === files.length - 1 ? failed : 0),
          });
          if (pauseAtCheckpoint) return;
        }
      }
      const latest = await deps.store.getRun(ownerId, runId);
      run = await deps.store.saveRun(ownerId, latest.revision, {
        ...latest,
        items: latest.items.map((entry) => (entry.id === item.id ? {
          ...entry, status: imported > 0 || duplicates > 0 ? "imported" : "failed", progress: null,
          summary: `${imported.toLocaleString("en-US")} imported${duplicates > 0 ? ` · ${duplicates} already here` : ""}${failed > 0 ? ` · ${failed} skipped` : ""}`,
          error: imported === 0 && duplicates === 0 ? "Nothing could be read" : null,
        } : entry)),
        counts: { ...latest.counts, skipped: latest.counts.skipped + duplicates },
      });
    }
    const latest = await deps.store.getRun(ownerId, runId);
    if (latest.status !== "running") return;
    const failedItems = latest.items.filter((entry) => entry.status === "failed").length;
    const importedItems = latest.items.filter((entry) => entry.status === "imported").length;
    await deps.store.saveRun(ownerId, latest.revision, {
      ...latest, status: failedItems > 0 ? (importedItems > 0 ? "partial" : "failed") : "completed",
      progress: { done: latest.progress.total, total: latest.progress.total },
      counts: { imported: importedItems, skipped: latest.counts.skipped + latest.items.filter((entry) => entry.status === "skipped").length, failed: failedItems, total: latest.items.length },
      insights: latest.insights === "skipped" ? "skipped" : "done",
    });
  }

  function start(ownerId: string, runId: string): void {
    if (active.has(runId)) return;
    const job = execute(ownerId, runId).catch(async (error: unknown) => {
      console.warn("[setup-import] import stopped:", error instanceof Error ? error.name : "unknown");
      try {
        const latest = await deps.store.getRun(ownerId, runId);
        if (latest.status === "running") await deps.store.saveRun(ownerId, latest.revision, { ...latest, status: "paused", pausedReason: CHECKPOINT_PAUSE });
      } catch (saveError: unknown) {
        console.warn("[setup-import] could not mark the run paused:", saveError instanceof Error ? saveError.name : "unknown");
      }
    }).finally(() => active.delete(runId));
    active.set(runId, job);
  }

  const mapStore = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error: unknown) {
      if (error instanceof SetupImportStoreError) throw new SetupImportError(error.code);
      throw error;
    }
  };

  return {
    async targets(ownerId) {
      const cached = scans.get(ownerId);
      const found = cached ? cached.tools.filter((tool) => tool.found && tool.source !== "generic").length : null;
      return [{ computerId: LOCAL_COMPUTER_ID, computerName: deps.computerName ?? "Main computer", toolsFound: found }];
    },
    async scan(ownerId, computerId) {
      // Other computers scan through matrix-node (a later layer); refuse rather than pretend.
      if (computerId !== LOCAL_COMPUTER_ID) throw new SetupImportError("unavailable");
      const tools = await scanner(deps.scanHome);
      cacheScan(ownerId, tools);
      return {
        computerId, computerName: deps.computerName ?? "Main computer", scannedAt: now().toISOString(),
        tools: tools.map(({ transcriptFiles: _files, ...tool }) => tool),
      };
    },
    async createRun(ownerId, computerId, sources) {
      if (computerId !== LOCAL_COMPUTER_ID) throw new SetupImportError("unavailable");
      const tools = await freshScan(ownerId);
      const picked = new Set(sources);
      const items: ImportRunItem[] = [];
      let historyBytes = 0;
      for (const tool of tools) {
        if (!picked.has(tool.source) || !tool.found || tool.counts.sessions === 0) continue;
        for (const path of tool.transcriptFiles.slice(0, MAX_FILES_PER_RUN)) {
          try {
            const info = await lstat(path);
            if (info.isFile()) historyBytes += Math.min(info.size, MAX_FILE_BYTES);
          } catch (error: unknown) {
            console.warn("[setup-import] size unread:", (error as NodeJS.ErrnoException).code ?? "unknown");
          }
        }
        items.push({
          id: `history-${tool.source}`, source: tool.source, kind: "transcript_batch", label: `${tool.label} history`, count: tool.counts.sessions,
          summary: `${tool.counts.sessions.toLocaleString("en-US")} sessions`, conflict: false, secretsStripped: 0, rejected: null,
          status: "pending", error: null, needsVault: 0, progress: null,
        });
      }
      if (items.length === 0) throw new SetupImportError("invalid_request");
      const total = items.reduce((sum, item) => sum + item.count, 0);
      return deps.store.insertRun(ownerId, {
        id: randomUUID(), computerId, status: "preview", sources: [...picked], items, counts: { imported: 0, skipped: 0, failed: 0, total: items.length },
        progress: { done: 0, total }, checkpointAt: null, historyBytes, recentDays: 30, corruptLines: 0, pausedReason: null, insights: "queued",
        keychainKeys: 0, revision: 0, createdAt: now().toISOString(),
      });
    },
    getRun: (ownerId, runId) => mapStore(() => deps.store.getRun(ownerId, runId)),
    async apply(ownerId, input) {
      return mapStore(async () => {
        const run = await deps.store.getRun(ownerId, input.runId);
        if (run.status !== "preview" || run.revision !== input.baseRevision) throw new SetupImportError("conflict");
        if (active.size >= MAX_ACTIVE_RUNS) throw new SetupImportError("busy");
        const saved = await deps.store.saveRun(ownerId, input.baseRevision, {
          ...run, status: "running", items: run.items.map((item) => (item.rejected ? { ...item, status: "skipped" } : { ...item, status: "running" })),
        });
        start(ownerId, run.id);
        return saved;
      });
    },
    async undoItem(ownerId, runId, itemId) {
      return mapStore(async () => {
        const run = await deps.store.getRun(ownerId, runId);
        const item = run.items.find((entry) => entry.id === itemId);
        if (!item) throw new SetupImportError("not_found");
        if (item.status !== "imported") return run;
        const paths = await deps.store.undoFiles(ownerId, runId, itemId);
        for (const path of paths) {
          // Only files Matrix wrote under its own history folder are removed.
          if (!resolveWithinHome(deps.matrixHome, path) || !path.startsWith(`${deps.matrixHome.replace(/\/$/, "")}/history/`)) continue;
          await unlink(path).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[setup-import] undo could not remove a file:", (error as NodeJS.ErrnoException).code ?? "unknown");
          });
        }
        const latest = await deps.store.getRun(ownerId, runId);
        const items = latest.items.map((entry) => (entry.id === itemId ? { ...entry, status: "undone" as const } : entry));
        return deps.store.saveRun(ownerId, latest.revision, { ...latest, items, counts: { ...latest.counts, imported: items.filter((entry) => entry.status === "imported").length } });
      });
    },
    async control(ownerId, input) {
      return mapStore(async () => {
        const run = await deps.store.getRun(ownerId, input.runId);
        if (run.revision !== input.baseRevision) throw new SetupImportError("conflict");
        if (input.action === "skip_insights") return deps.store.saveRun(ownerId, run.revision, { ...run, insights: "skipped" });
        if (input.action === "pause" && run.status === "running") return deps.store.saveRun(ownerId, run.revision, { ...run, status: "paused", pausedReason: "Paused at a checkpoint. Resume picks up here." });
        if (input.action === "resume" && run.status === "paused") {
          const saved = await deps.store.saveRun(ownerId, run.revision, { ...run, status: "running", pausedReason: null });
          start(ownerId, run.id);
          return saved;
        }
        if (input.action === "cancel" && (run.status === "running" || run.status === "paused" || run.status === "preview")) {
          return deps.store.saveRun(ownerId, run.revision, { ...run, status: "cancelled", pausedReason: null });
        }
        throw new SetupImportError("conflict");
      });
    },
    async welcomeReport(ownerId, runId) {
      const run = await mapStore(() => deps.store.getRun(ownerId, runId));
      if (run.status === "running" || run.status === "paused" || run.status === "preview") return { status: "pending" };
      const bySource = await deps.store.importedBySource(ownerId);
      const sessions = bySource.reduce((sum, row) => sum + row.files, 0);
      if (sessions < MIN_SESSIONS_FOR_REPORT) return { status: "unavailable", reason: "not_enough_sessions" };
      // The ai-insights runner (Academy ED-2) fills timing, value and findings when it is wired in.
      return {
        status: "ready", sessions, activeHours: null, peakDays: null, parallelism: null, estimatedApiValueMinor: null, cacheHitPct: null,
        harnesses: bySource.flatMap((row) => {
          const source = ImportSourceSchema.safeParse(row.source);
          return source.success ? [{ source: source.data, sessions: row.files }] : [];
        }).slice(0, 12),
        topSkills: [], imported: { skills: 0, projects: 0, livePanes: 0, keysNeeded: 0 }, findings: [], academySeeded: false,
      };
    },
    async close() {
      closing = true;
      await Promise.allSettled([...active.values()]);
    },
  };
}
