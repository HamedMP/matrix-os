import { z } from "zod/v4";
import { SAFE_SLUG } from "#contract-primitives";
import { AppFileDirSchema, AppFilePathSchema } from "#app-files";
import { JsonPatchSchema } from "#blackboard/patch";
import { ViewIdSchema } from "#blackboard/view";

/**
 * Schemas of the App OS operations for projects, files, routines, memory, app
 * tables, computers, runs, pull requests, the app store and views (spec 2797 →
 * Data layer → Operations to add). As in part 1, rows are flat, each row
 * schema matches the `shape` its operation declares, and outputs keep only
 * their own fields, so parsing a native reply projects it.
 */

const Text = (max: number) => z.string().max(max);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}))?$/);
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Slug = z.string().regex(SAFE_SLUG);
const Limit = z.int().min(1).max(100);
const Name = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
const Field = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const RunId = z.string().regex(/^run_[A-Za-z0-9_-]{1,160}$/);
const RowId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const GalleryId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const Ok = z.object({ ok: z.literal(true) });

/** Rows one `db.find` may return, and the most rows any transform reads (spec → View spec → Limits). */
export const APP_OS_DB_ROW_LIMIT = 10_000;

// ── Projects, worktrees, pull requests ────────────────────────────────────
export const AppOsProjectRowSchema = z.object({
  name: Text(200), path: Text(1_024), isGit: z.boolean(), branch: Text(200), dirtyCount: Count, modified: Text(40),
});
export const AppOsWorktreeRowSchema = z.object({
  id: Text(128), project: Slug, branch: Text(200), sourceBranch: Text(200),
  dirty: z.enum(["unknown", "clean", "dirty"]), dirtyCount: Count, prNumber: Count, createdAt: IsoDate,
});
export const AppOsFileDiffRowSchema = z.object({
  path: Text(1_024), oldPath: Text(1_024), status: Text(20), additions: Count, deletions: Count,
  binary: z.boolean(), patch: Text(16_000), truncated: z.boolean(),
});
export const AppOsPullRequestSchema = z.object({
  number: Count, title: Text(300), author: Text(100), headRef: Text(200), baseRef: Text(200), state: Text(20),
});

// ── Files ───────────────────────────────────────────────────────────────
export const AppOsFileEntrySchema = z.object({
  name: Text(255), path: Text(1_024), kind: z.enum(["file", "dir"]), size: Count, modifiedAt: IsoDate,
});
export const APP_OS_FILE_TEXT_LIMIT = 256 * 1024;
export const AppOsFileContentSchema = z.object({
  path: Text(1_024), text: Text(APP_OS_FILE_TEXT_LIMIT), size: Count, mimeType: Text(120), truncated: z.boolean(),
});

// ── Routines and memory ─────────────────────────────────────────────────
export const AppOsRoutineRowSchema = z.object({
  id: Text(128), name: Text(200), schedule: Text(200), lastRunAt: Text(40), createdAt: IsoDate,
});
export const AppOsMemoryRowSchema = z.object({
  id: Text(128), content: Text(2_000), category: Text(60), source: Text(200), at: Text(40),
});

// ── App tables ──────────────────────────────────────────────────────────
const Scalar = z.union([z.string().max(10_000), z.number().finite(), z.boolean(), z.null()]);
const Comparable = z.union([z.string().max(1_000), z.number().finite(), z.boolean()]);
const Ordered = z.union([z.string().max(1_000), z.number().finite()]);
const Condition = z.union([
  Comparable,
  z.null(),
  z.strictObject({
    $eq: Comparable.optional(), $ne: Comparable.optional(),
    $lt: Ordered.optional(), $lte: Ordered.optional(), $gt: Ordered.optional(), $gte: Ordered.optional(),
    $in: z.array(Comparable).max(100).optional(), $like: z.string().max(200).optional(), $ilike: z.string().max(200).optional(),
  }),
]);
const TableRef = { app: Slug, table: Name };
const Where = z.record(Name, Condition).refine((where) => Object.keys(where).length <= 16, "Too many conditions");
const Data = z.record(Name, Scalar).refine((data) => Object.keys(data).length <= 64, "Too many columns");
export const AppOsDbRowSchema = z.record(z.string().max(64), z.unknown());

// ── Computers and runs ──────────────────────────────────────────────────
export const AppOsComputerRowSchema = z.object({ id: Text(128), name: Text(120), online: z.boolean(), agents: Count });
export const AppOsComputerEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), computers: z.array(AppOsComputerRowSchema).max(100) }),
  z.object({ type: z.literal("changed"), computer: AppOsComputerRowSchema }),
]);
export const AppOsRunNodeSchema = z.object({
  id: Text(160), parentId: Text(160), title: Text(200),
  status: z.enum(["queued", "running", "waiting", "done", "failed", "cancelled"]), at: IsoDate,
});
export const AppOsRunEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), nodes: z.array(AppOsRunNodeSchema).max(500) }),
  z.object({ type: z.literal("changed"), node: AppOsRunNodeSchema }),
]);

// ── Store and app permissions ───────────────────────────────────────────
export const AppOsListingSchema = z.object({
  id: GalleryId, name: Text(80), collection: z.enum(["personal", "business"]), category: Text(50),
  description: Text(240), tagline: Text(100), installed: z.boolean(),
});
export const AppOsOrgAppRowSchema = z.object({ slug: Slug, name: Text(120), organization: Text(120), role: Text(40) });

const LISTING_SHAPE = "{id: string, name: string, collection: string, category: string, description: string, tagline: string, installed: boolean}";

/** Entries for `APP_OS_OPERATIONS`; `shape` is the `DataShape` of the output or event. */
export const APP_OS_PART2_OPERATIONS = {
  "projects.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{name: string, path: string, isGit: boolean, branch: string, dirtyCount: number, modified: string}>",
    input: z.strictObject({}),
    output: z.array(AppOsProjectRowSchema).max(500),
  },
  "worktrees.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{id: string, project: string, branch: string, sourceBranch: string, dirty: string, dirtyCount: number, prNumber: number, createdAt: date}>",
    input: z.strictObject({ projectSlug: Slug }),
    output: z.array(AppOsWorktreeRowSchema).max(500),
  },
  /** The files of one commit. Patch text is code, so it needs the same scope as reading Chats. */
  "worktrees.diff": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    shape: "rows<{path: string, oldPath: string, status: string, additions: number, deletions: number, binary: boolean, patch: string, truncated: boolean}>",
    input: z.strictObject({ projectSlug: Slug, sha: z.string().regex(/^[0-9a-f]{4,64}$/i) }),
    output: z.array(AppOsFileDiffRowSchema).max(200),
  },
  "files.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "files.read",
    shape: "rows<{name: string, path: string, kind: string, size: number, modifiedAt: date}>",
    input: z.strictObject({ dir: AppFileDirSchema, limit: Limit.optional() }),
    output: z.array(AppOsFileEntrySchema).max(100),
  },
  /** Text files only, first 256 KB. */
  "files.read": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "files.read",
    shape: "{path: string, text: string, size: number, mimeType: string, truncated: boolean}",
    input: z.strictObject({ path: AppFilePathSchema }),
    output: AppOsFileContentSchema,
  },
  "routines.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{id: string, name: string, schedule: string, lastRunAt: string, createdAt: date}>",
    input: z.strictObject({ limit: Limit.optional() }),
    output: z.array(AppOsRoutineRowSchema).max(100),
  },
  /**
   * TODO(2797): integrations have no per-service App OS scope yet, so this
   * operation answers `unavailable` until the scope model names one per service.
   */
  "integrations.query": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<any>",
    input: z.strictObject({ service: Name, action: Name, limit: Limit.optional() }),
    output: z.array(AppOsDbRowSchema).max(100),
  },
  "memory.search": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "memory.read",
    shape: "rows<{id: string, content: string, category: string, source: string, at: string}>",
    input: z.strictObject({ query: z.string().trim().min(1).max(200), limit: Limit.optional() }),
    output: z.array(AppOsMemoryRowSchema).max(100),
  },
  /** `db.*` may only name tables of the apps the view lists (spec → Source rules); the gateway checks it per call. */
  "db.find": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<any>",
    input: z.strictObject({
      ...TableRef, where: Where.optional(),
      orderBy: z.record(Name, z.enum(["asc", "desc"])).refine((order) => Object.keys(order).length <= 4).optional(),
      limit: z.int().min(1).max(APP_OS_DB_ROW_LIMIT).optional(), offset: z.int().min(0).max(100_000).optional(),
    }),
    output: z.array(AppOsDbRowSchema).max(APP_OS_DB_ROW_LIMIT),
  },
  "db.count": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "number",
    input: z.strictObject({ ...TableRef, where: Where.optional() }),
    output: Count,
  },
  "db.insert": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "{id: string}",
    input: z.strictObject({ ...TableRef, data: Data }),
    output: z.object({ id: Text(128) }),
  },
  "db.update": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "{ok: boolean}",
    input: z.strictObject({ ...TableRef, id: RowId, data: Data }),
    output: Ok,
  },
  "db.delete": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "{ok: boolean}",
    input: z.strictObject({ ...TableRef, id: RowId }),
    output: Ok,
  },
  /** TODO(2797): the owner's computers live in the platform's hostd registry, which the runtime gateway cannot read yet. */
  "computers.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{id: string, name: string, online: boolean, agents: number}>",
    input: z.strictObject({}),
    output: z.array(AppOsComputerRowSchema).max(100),
  },
  "computers.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: null,
    shape: "stream<computerEvent>",
    input: z.strictObject({}),
    event: AppOsComputerEventSchema,
  },
  /** TODO(2797): no coordinator-session run tree exists in the gateway yet; `runs.*` answer `unavailable`. */
  "runs.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "tree",
    input: z.strictObject({ runId: RunId }),
    output: z.object({ id: RunId, nodes: z.array(AppOsRunNodeSchema).max(500) }),
  },
  "runs.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: null,
    shape: "stream<runEvent>",
    input: z.strictObject({ runId: RunId }),
    event: AppOsRunEventSchema,
  },
  /** The host always confirms a decision (spec → Host-drawn surfaces). */
  "runs.decide": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.approve",
    shape: "{ok: boolean}",
    input: z.strictObject({ runId: RunId, gateId: RowId, decision: z.enum(["approve", "decline"]) }),
    output: Ok,
  },
  "runs.pause": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.run",
    shape: "{ok: boolean}",
    input: z.strictObject({ runId: RunId }),
    output: Ok,
  },
  /** TODO(2797): check runs and diff stats need a GitHub reader the project manager does not have yet. */
  "prs.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    shape: "{number: number, title: string, author: string, headRef: string, baseRef: string, state: string}",
    input: z.strictObject({ projectSlug: Slug, number: z.int().min(1).max(1_000_000_000) }),
    output: AppOsPullRequestSchema,
  },
  "store.search": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: `rows<${LISTING_SHAPE}>`,
    input: z.strictObject({
      query: z.string().trim().max(100).optional(),
      collection: z.enum(["personal", "business"]).optional(),
      limit: Limit.optional(),
    }),
    output: z.array(AppOsListingSchema).max(100),
  },
  "store.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: LISTING_SHAPE,
    input: z.strictObject({ id: GalleryId }),
    output: AppOsListingSchema,
  },
  "store.install": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "apps.write",
    shape: "{installId: string, status: string}",
    input: z.strictObject({ id: GalleryId }),
    output: z.object({ installId: Slug, status: z.enum(["installed", "already_installed"]) }),
  },
  "apps.permissions": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "{runsOn: string, scopes: series<string>, data: series<string>, integrations: series<string>}",
    input: z.strictObject({ slug: Slug }),
    output: z.object({
      runsOn: Text(20),
      scopes: z.array(Text(40)).max(32),
      data: z.array(Name).max(64),
      integrations: z.array(Text(128)).max(100),
    }),
  },
  /** TODO(2797): organization drives hold files, not apps; no reader of apps shared with an organization exists yet. */
  "org.apps.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{slug: string, name: string, organization: string, role: string}>",
    input: z.strictObject({}),
    output: z.array(AppOsOrgAppRowSchema).max(200),
  },
  "blackboard.views.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "blackboard.write",
    shape: "{view: tree, revision: number}",
    input: z.strictObject({ viewId: ViewIdSchema }),
    output: z.object({ view: z.record(z.string(), z.unknown()), revision: Count }),
  },
  "blackboard.views.patch": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "blackboard.write",
    shape: "{revision: number}",
    input: z.strictObject({
      viewId: ViewIdSchema,
      baseRevision: z.int().min(1),
      mutationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      ops: JsonPatchSchema,
      summary: z.string().trim().min(1).max(120),
    }),
    output: z.object({ revision: Count }),
  },
} as const;

/**
 * Operations that change something. A view may run them only as actions,
 * never as sources, so reading a view never writes (spec → Source rules → Writes).
 */
export const APP_OS_WRITE_OPERATIONS: ReadonlySet<string> = new Set([
  "permissions.request", "kernel.submit", "terminal.tab.attach",
  "apps.open", "chats.send", "chats.approve", "agents.start", "agents.stop",
  "db.insert", "db.update", "db.delete", "runs.decide", "runs.pause", "store.install", "blackboard.views.patch",
]);
