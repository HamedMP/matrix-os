import { z } from "zod/v4";

/**
 * Bring your setup (spec 2798 §9, Figma 87.5-87.8): detect agent tools on a connected computer,
 * preview what would come over, import with per-item undo, then the Welcome Report. Originals are
 * never modified; inline secrets are stripped, never copied in clear.
 */

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();

export const IMPORT_SOURCES = ["herdr", "t3code", "claude-code", "codex", "orca", "conductor", "cursor", "opencode", "pi", "openclaw", "antigravity", "generic"] as const;
export const ImportSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSourceSchema>;

export const DetectedToolSchema = z.strictObject({
  source: ImportSourceSchema,
  label: z.string().max(40),
  found: z.boolean(),
  /** "1,240 sessions · 14 skills · 4 MCPs": counts only. */
  counts: z.strictObject({ sessions: z.number().int().nonnegative(), skills: z.number().int().nonnegative(), mcps: z.number().int().nonnegative(), livePanes: z.number().int().nonnegative() }),
  paths: z.array(z.string().max(256)).max(4),
});
export type DetectedTool = z.infer<typeof DetectedToolSchema>;

export const ScanRequestSchema = z.strictObject({ computerId: z.string().min(1).max(128) });
export const ScanResultSchema = z.strictObject({
  computerId: z.string().min(1).max(128),
  computerName: z.string().max(64),
  tools: z.array(DetectedToolSchema).max(IMPORT_SOURCES.length),
  scannedAt: Timestamp,
});
export type ScanResult = z.infer<typeof ScanResultSchema>;

export const ImportItemKindSchema = z.enum(["project", "worktree", "live_pane", "skill", "agent", "mcp", "config", "rabbit", "transcript_batch"]);
export const ConflictChoiceSchema = z.enum(["keep_both", "replace", "skip"]);
export type ConflictChoice = z.infer<typeof ConflictChoiceSchema>;

export const PreviewItemSchema = z.strictObject({
  id: Id,
  source: ImportSourceSchema,
  kind: ImportItemKindSchema,
  label: z.string().max(120),
  /** Set when an item with the same name already exists in Matrix. */
  conflict: z.boolean(),
  /** Inline secrets removed from this item's config. */
  secretsStripped: z.number().int().nonnegative(),
  /** Rejected as unsafe (e.g. a rule that grants root); listed, never imported. */
  rejected: z.string().max(160).nullable(),
});
export type PreviewItem = z.infer<typeof PreviewItemSchema>;

export const ImportRunStatusSchema = z.enum(["preview", "running", "completed", "partial", "cancelled", "failed"]);
export type ImportRunStatus = z.infer<typeof ImportRunStatusSchema>;
export const ImportItemStatusSchema = z.enum(["pending", "imported", "skipped", "failed", "undone"]);

export const ImportRunSchema = z.strictObject({
  id: Id,
  computerId: z.string().min(1).max(128),
  status: ImportRunStatusSchema,
  sources: z.array(ImportSourceSchema).max(IMPORT_SOURCES.length),
  items: z.array(PreviewItemSchema.extend({ status: ImportItemStatusSchema, error: z.string().max(160).nullable() })).max(500),
  counts: z.strictObject({ imported: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  /** Paused at a checkpoint (disk full, connection drop). */
  pausedReason: z.string().max(160).nullable(),
  keychainKeys: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  createdAt: Timestamp,
});
export type ImportRun = z.infer<typeof ImportRunSchema>;

export const CreateImportRunRequestSchema = z.strictObject({ computerId: z.string().min(1).max(128), sources: z.array(ImportSourceSchema).min(1).max(IMPORT_SOURCES.length) });

export const ApplyImportRequestSchema = z.strictObject({
  runId: Id,
  choices: z.record(Id, ConflictChoiceSchema),
  /** Opt-in, unchecked by default: move OS Keychain keys into the Matrix Vault. */
  vaultHandoff: z.boolean(),
  baseRevision: z.number().int().nonnegative(),
});
export type ApplyImportRequest = z.infer<typeof ApplyImportRequestSchema>;

export const UndoImportItemRequestSchema = z.strictObject({ runId: Id, itemId: Id });

export const WelcomeReportSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  /** Insights timed out or fewer than 10 sessions ("Retry insights"). */
  z.strictObject({ status: z.literal("unavailable"), reason: z.enum(["timed_out", "not_enough_sessions"]) }),
  z.strictObject({
    status: z.literal("ready"),
    sessions: z.number().int().nonnegative(),
    activeHours: z.number().nonnegative(),
    /** Null for tools that do not measure it (Cursor). */
    estimatedApiValueMinor: z.number().int().nonnegative().nullable(),
    cacheHitPct: z.number().min(0).max(100).nullable(),
    harnesses: z.array(z.strictObject({ source: ImportSourceSchema, sessions: z.number().int().nonnegative() })).max(IMPORT_SOURCES.length),
    findings: z.array(z.string().max(160)).max(3),
    academySeeded: z.boolean(),
  }),
]);
export type WelcomeReport = z.infer<typeof WelcomeReportSchema>;

export const SetupImportErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "import_disk_full", "uid_mismatch"]);
export type SetupImportErrorCode = z.infer<typeof SetupImportErrorCodeSchema>;
