import { z } from "zod/v4";

/**
 * Bring your setup (spec 2798 §9, Figma 87.5-87.8): detect agent tools on a connected computer,
 * preview what would come over, import with per-item undo, then the Welcome Report. Originals are
 * never modified. The importer skips known credential files. Inline transcript redaction is best
 * effort and covers recognized credential fields and token shapes.
 */

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();
const Count = z.number().int().nonnegative();
/** Short display text: no control characters. */
const Label = (max: number) => z.string().max(max).regex(/^[^\p{Cc}]*$/u);

export const IMPORT_SOURCES = ["herdr", "t3code", "claude-code", "codex", "orca", "conductor", "cursor", "opencode", "pi", "openclaw", "antigravity", "generic"] as const;
export const ImportSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSourceSchema>;

export const ComputerIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const DetectedToolSchema = z.strictObject({
  source: ImportSourceSchema,
  label: z.string().max(40),
  found: z.boolean(),
  /** Counts only; no file bytes leave the machine during a scan. */
  counts: z.strictObject({ sessions: Count, skills: Count, mcps: Count, livePanes: Count }),
  /** The tool's own words: "1,240 sessions", "6 live panes", "keybindings". */
  highlights: z.array(Label(40)).max(4),
  paths: z.array(z.string().max(256)).max(4),
});
export type DetectedTool = z.infer<typeof DetectedToolSchema>;

export const ScanRequestSchema = z.strictObject({ computerId: ComputerIdSchema });
export const ScanResultSchema = z.strictObject({
  computerId: ComputerIdSchema,
  computerName: z.string().max(64),
  tools: z.array(DetectedToolSchema).max(IMPORT_SOURCES.length),
  scannedAt: Timestamp,
});
export type ScanResult = z.infer<typeof ScanResultSchema>;

/** A computer the owner can scan, with what its last scan found (87.5 "This computer · 6 tools found"). */
export const ScanTargetSchema = z.strictObject({
  computerId: ComputerIdSchema,
  computerName: z.string().max(64),
  toolsFound: Count.nullable(),
});
export type ScanTarget = z.infer<typeof ScanTargetSchema>;

export const ImportItemKindSchema = z.enum(["project", "worktree", "live_pane", "skill", "agent", "mcp", "config", "rabbit", "transcript_batch"]);
export type ImportItemKind = z.infer<typeof ImportItemKindSchema>;
export const ConflictChoiceSchema = z.enum(["keep_both", "replace", "skip"]);
export type ConflictChoice = z.infer<typeof ConflictChoiceSchema>;

export const PreviewItemSchema = z.strictObject({
  id: Id,
  source: ImportSourceSchema,
  kind: ImportItemKindSchema,
  label: z.string().max(120),
  /** How many things the item stands for (6 panes, 1,970 transcripts). */
  count: Count,
  /** One plain line: "4 Herdr + 2 tmux", "12 projects · 7 worktrees". */
  summary: Label(120),
  /** Set when an item with the same name already exists in Matrix. */
  conflict: z.boolean(),
  /** Inline secrets removed from this item's config. */
  secretsStripped: Count,
  /** Rejected as unsafe (e.g. a rule that grants root); listed, never imported. */
  rejected: z.string().max(160).nullable(),
});
export type PreviewItem = z.infer<typeof PreviewItemSchema>;

export const ImportRunStatusSchema = z.enum(["preview", "running", "paused", "completed", "partial", "cancelled", "failed"]);
export type ImportRunStatus = z.infer<typeof ImportRunStatusSchema>;
export const ImportItemStatusSchema = z.enum(["pending", "running", "imported", "skipped", "failed", "undone"]);
export type ImportItemStatus = z.infer<typeof ImportItemStatusSchema>;
export const InsightsStatusSchema = z.enum(["queued", "running", "done", "skipped", "failed"]);

export const ImportProgressSchema = z.strictObject({ done: Count, total: Count, unit: z.enum(["items", "bytes"]), ratePerSec: z.number().nonnegative().nullable() });
export type ImportProgress = z.infer<typeof ImportProgressSchema>;

export const ImportRunItemSchema = PreviewItemSchema.extend({
  status: ImportItemStatusSchema,
  error: z.string().max(160).nullable(),
  /** Imported MCP keys that still need a value in the Matrix Vault. */
  needsVault: Count,
  progress: ImportProgressSchema.nullable(),
});
export type ImportRunItem = z.infer<typeof ImportRunItemSchema>;

export const ImportRunSchema = z.strictObject({
  id: Id,
  computerId: ComputerIdSchema,
  status: ImportRunStatusSchema,
  sources: z.array(ImportSourceSchema).max(IMPORT_SOURCES.length),
  items: z.array(ImportRunItemSchema).max(500),
  counts: z.strictObject({ imported: Count, skipped: Count, failed: Count, total: Count }),
  /** Sessions streamed so far, for "84% · 1,842 / 2,192". */
  progress: z.strictObject({ done: Count, total: Count }),
  /** Last resumable SHA-256 checkpoint. */
  checkpointAt: Timestamp.nullable(),
  /** Bytes of history that stream to `~/history/` on the Main computer (never R2). */
  historyBytes: Count,
  /** Recent days materialized as Studio chats. */
  recentDays: z.number().int().min(1).max(365),
  /** Lines skipped as corrupt, reported, never fatal. */
  corruptLines: Count,
  /** Paused at a checkpoint (disk full, connection drop). */
  pausedReason: z.string().max(160).nullable(),
  insights: InsightsStatusSchema,
  keychainKeys: Count,
  revision: z.number().int().nonnegative(),
  createdAt: Timestamp,
});
export type ImportRun = z.infer<typeof ImportRunSchema>;

export const CreateImportRunRequestSchema = z.strictObject({ computerId: ComputerIdSchema, sources: z.array(ImportSourceSchema).min(1).max(IMPORT_SOURCES.length) });

export const ApplyImportRequestSchema = z.strictObject({
  runId: Id,
  choices: z.record(Id, ConflictChoiceSchema),
  /** Opt-in, unchecked by default: move OS Keychain keys into the Matrix Vault. */
  vaultHandoff: z.boolean(),
  baseRevision: z.number().int().nonnegative(),
});
export type ApplyImportRequest = z.infer<typeof ApplyImportRequestSchema>;

export const UndoImportItemRequestSchema = z.strictObject({ runId: Id, itemId: Id });

export const IMPORT_RUN_ACTIONS = ["pause", "resume", "cancel", "skip_insights"] as const;
export const ImportRunControlRequestSchema = z.strictObject({ runId: Id, action: z.enum(IMPORT_RUN_ACTIONS), baseRevision: z.number().int().nonnegative() });
export type ImportRunControlRequest = z.infer<typeof ImportRunControlRequestSchema>;

export const InsightFindingSchema = z.strictObject({
  tag: z.enum(["strong", "quick_win", "opportunity"]),
  title: Label(80),
  detail: Label(120),
});
export type InsightFinding = z.infer<typeof InsightFindingSchema>;

export const WelcomeReportSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  /** Insights timed out or fewer than 10 sessions ("Retry insights"). */
  z.strictObject({ status: z.literal("unavailable"), reason: z.enum(["timed_out", "not_enough_sessions"]) }),
  z.strictObject({
    status: z.literal("ready"),
    sessions: Count,
    /** Null until the insights runner has measured it. */
    activeHours: z.number().nonnegative().nullable(),
    /** "Tue–Thu". */
    peakDays: Label(16).nullable(),
    /** Average sessions running at once. */
    parallelism: z.number().nonnegative().nullable(),
    /** Null for tools that do not measure it (Cursor). Labeled as API list prices. */
    estimatedApiValueMinor: z.number().int().nonnegative().nullable(),
    cacheHitPct: z.number().min(0).max(100).nullable(),
    harnesses: z.array(z.strictObject({ source: ImportSourceSchema, sessions: Count })).max(IMPORT_SOURCES.length),
    topSkills: z.array(z.strictObject({ name: Label(40), uses: Count })).max(3),
    imported: z.strictObject({ skills: Count, projects: Count, livePanes: Count, keysNeeded: Count }),
    findings: z.array(InsightFindingSchema).max(3),
    academySeeded: z.boolean(),
  }),
]);
export type WelcomeReport = z.infer<typeof WelcomeReportSchema>;

export const SetupImportErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "import_disk_full", "uid_mismatch"]);
export type SetupImportErrorCode = z.infer<typeof SetupImportErrorCodeSchema>;
