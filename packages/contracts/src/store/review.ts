import { z } from "zod/v4";
import { APP_DB_BUILTIN_COLUMNS } from "../app-data.js";
import { CollaborativeAppManifestDeclarationSchema } from "../collaboration-capabilities.js";
import { SitePublishingSchema } from "../sites.js";
import { StoreCategoryIdSchema, StoreListingIdSchema, StoreServiceIdSchema, StoreSlugSchema, StoreVersionNumberSchema } from "./listing.js";

/** The 25 MB budget applies to the sum of decoded file bytes. */
export const STORE_ARTIFACT_MAX_BYTES = 25_000_000;
export const STORE_ARTIFACT_MAX_FILES = 2000;
const STORE_ARTIFACT_MAX_PATH_LENGTH = 512;

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
// Per-file base64 can round up independently. Allow six JSON bytes per UTF-16 path unit,
// plus the object keys, delimiters and the envelope.
export const STORE_ARTIFACT_JSON_MAX_BYTES = base64Length(STORE_ARTIFACT_MAX_BYTES)
  + STORE_ARTIFACT_MAX_FILES * (4 + 6 * STORE_ARTIFACT_MAX_PATH_LENGTH + 32) + 128;
const STORE_ARTIFACT_BASE64_MAX_BYTES = base64Length(STORE_ARTIFACT_JSON_MAX_BYTES);
/** Submit and download wrap the JSON artifact in base64 alongside bounded listing metadata. */
export const STORE_ARTIFACT_HTTP_MAX_BYTES = STORE_ARTIFACT_BASE64_MAX_BYTES + 64 * 1024;

/** The artifact: the clean copy minus left-out files, as a canonical JSON bundle addressed by sha256. */
export const StoreArtifactSchema = z.strictObject({
  format: z.literal("matrix-store-artifact/1"),
  files: z.array(z.strictObject({ path: z.string().min(1).max(STORE_ARTIFACT_MAX_PATH_LENGTH).regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0]+$/), base64: z.string().max(7_000_000) })).min(1).max(STORE_ARTIFACT_MAX_FILES),
});
export type StoreArtifact = z.infer<typeof StoreArtifactSchema>;

/** Per-file limits of an artifact. The platform's checks and the computer's verifier share them. */
export const STORE_ARTIFACT_LIMITS = {
  maxFiles: STORE_ARTIFACT_MAX_FILES,
  maxFileBytes: 5 * 1024 * 1024,
  // Leave room under the runtime's 1 MiB read limit for install metadata.
  maxManifestBytes: 64 * 1024,
  maxDepth: 16,
} as const;

export type StoreArtifactProblem =
  | { check: "manifest"; detail: "unsafe_path" | "duplicate_path" | "nested_manifest" | "path_conflict" | "invalid_manifest" | "invalid_storage" | "invalid_build" | "missing_built_entry" | "missing_index_html" }
  | { check: "runtime"; detail: "needs_server" }
  | { check: "size"; detail: "too_many_files" | "file_too_large" | "manifest_too_large" | "too_large" };

export type StoreArtifactValidation =
  | { ok: true; manifest: Record<string, unknown>; runtime: "static" | "vite"; entry: string }
  | ({ ok: false } & StoreArtifactProblem);

// Mirror app-runtime/manifest-schema.ts. The installer fills in missing identity and runtime
// fields. Keep other fields in the original manifest so the installer can use them.
const CommunityRuntimeManifestSchema = z.object({
  name: z.string().min(1).optional(),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  version: z.string().regex(/^\d+\.\d+\.\d+/).optional(),
  runtimeVersion: z.string().regex(/^[\^~]?\d+\.\d+\.\d+$/).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  icon: z.string().optional(),
  author: z.string().optional(),
  database: z.literal("postgres").optional(),
  scope: z.literal("personal").optional(),
  build: z.object({
    install: z.string().optional(),
    command: z.string(),
    output: z.string(),
    timeout: z.number().int().positive().optional(),
    sourceGlobs: z.array(z.string()).optional(),
  }).optional(),
  serve: z.object({
    start: z.string(),
    healthCheck: z.string().optional(),
    startTimeout: z.number().int().positive().optional(),
    idleShutdown: z.number().int().positive().optional(),
  }).optional(),
  resources: z.object({
    memoryMb: z.number().int().positive().optional(),
    cpuShares: z.number().int().positive().optional(),
    maxFileHandles: z.number().int().positive().optional(),
  }).optional(),
  permissions: z.array(z.string()).optional(),
  publishing: SitePublishingSchema.optional(),
  collaboration: CollaborativeAppManifestDeclarationSchema.optional(),
  listingTrust: z.string().optional(),
  hidden: z.boolean().optional(),
  designs: z.array(z.enum(["flat", "neumorphic", "macos-glass", "winxp", "win11"])).min(1).optional(),
  dev: z.boolean().optional(),
  distributionStatus: z.never().optional(),
});

const StorageIdentifierSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/);
/** Every PostgreSQL table already has these columns; creating one with the same name fails. */
const POSTGRES_SYSTEM_COLUMNS: readonly string[] = ["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid", "oid"];
const StorageColumnSchema = StorageIdentifierSchema.refine(name => !POSTGRES_SYSTEM_COLUMNS.includes(name));
/** The longest file or folder name the host filesystem holds, in UTF-8 bytes. */
const STORE_ARTIFACT_MAX_NAME_BYTES = 255;
const utf8 = new TextEncoder();
const StoreStorageTableSchema = z.object({
  columns: z.record(StorageColumnSchema, z.string()),
  indexes: z.array(StorageIdentifierSchema).optional(),
  uniqueIndexes: z.array(StorageIdentifierSchema).optional(),
}).superRefine((table, ctx) => {
  for (const kind of ["indexes", "uniqueIndexes"] as const) {
    for (const [index, column] of (table[kind] ?? []).entries()) {
      if (!APP_DB_BUILTIN_COLUMNS.includes(column) && !Object.hasOwn(table.columns, column)) {
        ctx.addIssue({ code: "custom", path: [kind, index], message: "Index column must be built in or declared in columns" });
      }
    }
  }
});
const StoreStorageSchema = z.object({
  tables: z.record(StorageIdentifierSchema, StoreStorageTableSchema)
    .refine(tables => Object.keys(tables).length <= 32).default({}),
}).optional();

/** Validate an optional Store storage declaration before review or database provisioning. */
export function validateStoreStorage(storage: unknown) {
  return StoreStorageSchema.safeParse(storage);
}

/**
 * The one definition of an installable artifact, used by the platform's automated checks and by
 * the computer's verifier, so a version never goes live that a computer then refuses. Pure.
 * - Paths: relative, "/" separated, no empty, "." or ".." segment, no dotfile or dot-folder, at
 *   most 16 segments of at most 255 UTF-8 bytes each, no duplicate, and no matrix.json below the
 *   root (one app per listing).
 * - Storage (optional): column names the app database can create, so none of PostgreSQL's own.
 * - Manifest (matrix.json, optional): valid runtime fields with personal scope. Static apps
 *   ship `index.html`. Vite apps must declare their build and ship `dist/index.html`,
 *   the entry the runtime serves.
 */
export function validateStoreArtifact(files: readonly { path: string; bytes: Uint8Array }[]): StoreArtifactValidation {
  if (files.length > STORE_ARTIFACT_LIMITS.maxFiles) return { ok: false, check: "size", detail: "too_many_files" };
  const paths = new Set<string>();
  let totalBytes = 0;
  for (const file of files) {
    const parts = file.path.split("/");
    if (file.path.includes("\\") || file.path.includes("\0") || parts.length > STORE_ARTIFACT_LIMITS.maxDepth
      || parts.some(p => p === "" || p.startsWith(".") || utf8.encode(p).length > STORE_ARTIFACT_MAX_NAME_BYTES)) {
      return { ok: false, check: "manifest", detail: "unsafe_path" };
    }
    if (paths.has(file.path)) return { ok: false, check: "manifest", detail: "duplicate_path" };
    if (parts.length > 1 && parts[parts.length - 1]!.toLowerCase() === "matrix.json") return { ok: false, check: "manifest", detail: "nested_manifest" };
    if (file.bytes.length > STORE_ARTIFACT_LIMITS.maxFileBytes) return { ok: false, check: "size", detail: "file_too_large" };
    totalBytes += file.bytes.length;
    if (totalBytes > STORE_ARTIFACT_MAX_BYTES) return { ok: false, check: "size", detail: "too_large" };
    paths.add(file.path);
  }
  // Installation always writes a root manifest, including when the artifact omits it.
  paths.add("matrix.json");
  for (const path of paths) {
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      if (paths.has(path.slice(0, slash))) return { ok: false, check: "manifest", detail: "path_conflict" };
    }
  }
  let manifest: Record<string, unknown> = {};
  const manifestFile = files.find(f => f.path === "matrix.json");
  if (manifestFile) {
    if (manifestFile.bytes.length > STORE_ARTIFACT_LIMITS.maxManifestBytes) return { ok: false, check: "size", detail: "manifest_too_large" };
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestFile.bytes)); }
    catch (error) {
      // SyntaxError: not JSON. TypeError: not UTF-8. Anything else is a bug and is not hidden.
      if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
      return { ok: false, check: "manifest", detail: "invalid_manifest" };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, check: "manifest", detail: "invalid_manifest" };
    manifest = parsed as Record<string, unknown>;
    try {
      if (new TextEncoder().encode(JSON.stringify(manifest)).length > STORE_ARTIFACT_LIMITS.maxManifestBytes) {
        return { ok: false, check: "size", detail: "manifest_too_large" };
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { ok: false, check: "manifest", detail: "invalid_manifest" };
    }
  }
  if (!validateStoreStorage(manifest.storage).success) return { ok: false, check: "manifest", detail: "invalid_storage" };
  const runtime = manifest.runtime === undefined ? "static" : manifest.runtime;
  if (runtime !== "static" && runtime !== "vite") return { ok: false, check: "runtime", detail: "needs_server" };
  const parsed = CommunityRuntimeManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    const buildInvalid = runtime === "vite" && parsed.error.issues.every(issue => issue.path[0] === "build");
    return { ok: false, check: "manifest", detail: buildInvalid ? "invalid_build" : "invalid_manifest" };
  }
  if (runtime === "static") {
    return paths.has("index.html") ? { ok: true, manifest, runtime, entry: "index.html" } : { ok: false, check: "manifest", detail: "missing_index_html" };
  }
  const output = parsed.data.build?.output.replace(/^\.\//, "").replace(/\/+$/, "");
  if (output !== "dist") return { ok: false, check: "manifest", detail: "invalid_build" };
  const entry = "dist/index.html";
  return paths.has(entry) ? { ok: true, manifest, runtime, entry } : { ok: false, check: "manifest", detail: "missing_built_entry" };
}

/** R-RV-1: what a computer submits. The scrub summary carries counts and finding hashes, never values. */
export const StoreSubmissionSchema = z.strictObject({
  appSlug: StoreSlugSchema,
  listing: z.strictObject({
    name: z.string().trim().min(1).max(40),
    category: StoreCategoryIdSchema,
    tagline: z.string().trim().min(1).max(80),
    about: z.string().trim().max(2000),
    integrations: z.array(z.strictObject({ service: StoreServiceIdSchema, name: z.string().max(60), actions: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(16), required: z.boolean(), withoutIt: z.string().max(120) })).max(8),
  }),
  visibility: z.enum(["public", "org", "link"]),
  autoUpdate: z.boolean(),
  minMatrixVersion: StoreVersionNumberSchema.optional(),
  scrubSummary: z.strictObject({ removed: z.number().int().min(0), kept: z.number().int().min(0), filesChecked: z.number().int().min(1), findingHashes: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(1000) }),
  artifact: z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), base64: z.string().min(1).max(STORE_ARTIFACT_BASE64_MAX_BYTES) }),
  /** One id per submit attempt, reused on retry: a lost reply recovers the version already accepted. */
  requestId: z.uuid().optional(),
});
export type StoreSubmission = z.infer<typeof StoreSubmissionSchema>;

export const STORE_REQUIRED_CHECK_IDS = ["integrity", "manifest", "runtime", "secret_rescan", "capabilities", "remote_code", "obfuscation", "external_resources", "size"] as const;
export const STORE_CHECK_IDS = [...STORE_REQUIRED_CHECK_IDS, "signer"] as const;
export const StoreCheckIdSchema = z.enum(STORE_CHECK_IDS);
export type StoreCheckId = z.infer<typeof StoreCheckIdSchema>;

export const StoreVersionStateSchema = z.enum(["checks", "in_review", "live", "rejected", "withdrawn"]);
export type StoreVersionState = z.infer<typeof StoreVersionStateSchema>;

/**
 * R-PS-1 / R-RV-3: one listing as its publisher sees it. `live` is the release the Store serves
 * now; `latest` is the newest submission with its timeline, which can be a pending or rejected
 * version while an earlier one stays live. Anything that says "live" or "published" reads `live`.
 */
export const StorePublisherListingSchema = z.strictObject({
  listingId: StoreListingIdSchema,
  slug: StoreSlugSchema,
  name: z.string().max(40),
  visibility: z.enum(["public", "org", "link"]),
  status: z.enum(["draft", "live", "removed"]),
  installCount: z.number().int().min(0),
  rating: z.strictObject({ average: z.number().min(0).max(5), count: z.number().int().min(0) }),
  /** The live release and when it went live; null when the listing has none. */
  live: z.strictObject({ versionId: z.string().max(120), version: z.string().max(16), publishedAt: z.iso.datetime() }).nullable(),
  latest: z.strictObject({
    versionId: z.string().max(120),
    version: z.string().max(16),
    state: StoreVersionStateSchema,
    reviewRequired: z.boolean(),
    submittedAt: z.iso.datetime(),
    decidedAt: z.iso.datetime().nullable(),
    checks: z.array(z.strictObject({ checkId: StoreCheckIdSchema, status: z.enum(["passed", "failed", "skipped"]), detail: z.string().max(80) })).max(16),
    review: z.strictObject({ decision: z.enum(["approved", "rejected", "changes_requested"]), ruleId: z.string().max(16).nullable(), message: z.string().max(1000) }).nullable(),
  }).nullable(),
});
export type StorePublisherListing = z.infer<typeof StorePublisherListingSchema>;

export const StoreReviewDecisionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("decide"), baseRevision: z.number().int().min(1), decision: z.enum(["approved", "rejected", "changes_requested"]), ruleId: z.string().regex(/^\d{1,2}\.\d{1,2}$/).nullable(), message: z.string().trim().max(1000) }),
]);
export type StoreReviewDecision = z.infer<typeof StoreReviewDecisionSchema>;

/** Remote-code and miner heuristics for automated checks (R-RV-1). Pure; reads text, fetches nothing. */
export function detectRemoteCode(text: string): boolean {
  return /\beval\s*\(\s*(?:await\s+)?(?:fetch|atob)\b/.test(text)
    || /new\s+Function\s*\(\s*(?:await\s+)?(?:fetch|atob)\b/.test(text)
    || /coinhive|cryptonight|stratum\+tcp:\/\//i.test(text);
}

const APP_CODE = /\.(?:html?|[cm]?[jt]sx?|vue|svelte)$/i;
const DECODED_EVALUATION = /\b(?:eval|Function)\s*\(\s*(?:await\s+)?(?:(?:atob|decodeURI(?:Component)?|unescape|String\.(?:fromCharCode|fromCodePoint))\s*\(|Buffer\.from\s*\()/;
const ENCODED_ESCAPE = /\\(?:x[\da-f]{2}|u(?:[\da-f]{4}|\{[\da-f]{1,6}\}))/gi;

/** R-RV-1 looks for encoded code and decoders. Ordinary minification is allowed. */
export function detectObfuscation({ path, text }: { path: string; text: string }): string | null {
  if (!APP_CODE.test(path)) return null;
  if (DECODED_EVALUATION.test(text)) return "decoded_code";
  let escapeCount = 0;
  let escapedUnits = 0;
  for (const [escape] of text.matchAll(ENCODED_ESCAPE)) {
    escapeCount += 1;
    escapedUnits += escape.length;
    if (escapeCount >= 16 && escapedUnits / text.length > 0.6) return "escaped_javascript";
  }
  return null;
}

const APP_MARKUP = /\.(?:html?|[jt]sx|vue|svelte)$/i;
const EXTERNAL_FETCH = /(?<![\w$.])(?:(?:window|globalThis)\.)?fetch\s*\(\s*["'`]\s*(?:https?:)?\/\//i;
const EXTERNAL_CSS = /(?:\burl\s*\(\s*["']?|@import\s*["'])\s*(?:https?:)?\/\//i;
const RESOURCE_TAG = /<(script|style|img|iframe|link)(?=[\s/>])[^<>]{0,4096}>/gi;
const EXTERNAL_SRC = /\s(?:src|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i;
const EXTERNAL_HREF = /\shref\s*=\s*["']?\s*(?:https?:)?\/\//i;
const LOADING_REL = /\srel\s*=\s*["']?(?:stylesheet|preload|modulepreload|icon)(?=[\s"'/>])/i;

/** Static checks for literal resource URLs blocked by the app iframe CSP. */
export function detectExternalResources({ path, text }: { path: string; text: string }): boolean {
  if (APP_CODE.test(path) && EXTERNAL_FETCH.test(text)) return true;
  if ((APP_MARKUP.test(path) || /\.css$/i.test(path)) && EXTERNAL_CSS.test(text)) return true;
  if (!APP_MARKUP.test(path)) return false;
  for (const [tag, name] of text.matchAll(RESOURCE_TAG)) {
    if (name?.toLowerCase() === "link") {
      if (LOADING_REL.test(tag) && EXTERNAL_HREF.test(tag)) return true;
    } else if (EXTERNAL_SRC.test(tag)) return true;
  }
  return false;
}

/** What the platform signs (R-IN-9b): the version's identity, its artifact and its review state. */
export function storeSignaturePayload(input: { listingId: string; versionId: string; artifactSha256: string; reviewState: string }): string {
  return ["matrix-store-sig/1", input.listingId, input.versionId, input.artifactSha256, input.reviewState].join("\n");
}

export const StoreSignedArtifactSchema = z.strictObject({
  listingId: StoreListingIdSchema,
  versionId: z.string().max(120),
  version: z.string().max(16),
  slug: StoreSlugSchema,
  name: z.string().max(40),
  reviewState: z.literal("live"),
  artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().regex(/^[A-Za-z0-9_-]{40,200}$/),
  signingKeyId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  capabilities: z.array(z.strictObject({ id: StoreServiceIdSchema, name: z.string().max(60), optional: z.boolean(), actions: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(16) })).max(8),
  artifactBase64: z.string().min(1).max(STORE_ARTIFACT_BASE64_MAX_BYTES),
  /**
   * The oldest Matrix that runs this exact release (absent: any). It is read with the artifact,
   * not from an earlier listing read, so an update is checked against the release it installs.
   */
  minMatrixVersion: StoreVersionNumberSchema.nullish(),
});
export type StoreSignedArtifact = z.infer<typeof StoreSignedArtifactSchema>;

export const StoreKeyringSchema = z.strictObject({ keys: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), publicKeyPem: z.string().max(2000) })).max(8) });
