/**
 * Office homes (spec 2788 §5): the Recent, Pinned and Continue lists of Docs
 * and Sheets, kept per owner in one gateway table and read by every surface
 * (the sandboxed apps through `/api/bridge/office`, Studio and the CLI
 * through `/api/office/home/*`).
 */
import { z } from "zod/v4";
import { AppFilePathSchema } from "#app-files";

export const OFFICE_HOME_BASE_PATH = "/api/office/home";
export const OFFICE_HOME_BRIDGE_PATH = "/api/bridge/office";
export const APP_OFFICE_HOME_CHANNEL = "native-app:office-home";

export const OFFICE_HOME_ROUTES = {
  list: "/list",
  touch: "/touch",
  pin: "/pin",
  remove: "/remove",
  restore: "/restore",
  import: "/import",
  thumbnail: "/thumbnail",
} as const;

/**
 * Live rows kept per (owner, app). Every write that can add a live row (an
 * open or save of a new file, an import, the Undo of a remove) evicts the
 * oldest unpinned rows beyond this in its own transaction. Removed rows inside
 * their Undo retention are not counted.
 */
export const OFFICE_HOME_MAX_ROWS = 500;
/**
 * Pinned rows per (owner, app). A pin past this answers `limit`. Pinned rows
 * are never evicted, so the cap keeps at least
 * `OFFICE_HOME_MAX_ROWS - OFFICE_HOME_MAX_PINNED` rows evictable: a new file
 * always finds room, whatever is pinned.
 */
export const OFFICE_HOME_MAX_PINNED = 400;
export const OFFICE_HOME_PAGE_MAX = 50;
export const OFFICE_HOME_PAGE_DEFAULT = 24;
export const OFFICE_HOME_IMPORT_MAX = 100;
export const OFFICE_HOME_REQUEST_MAX_BYTES = 64 * 1024;
export const OFFICE_HOME_IMPORT_MAX_BYTES = 128 * 1024;
export const OFFICE_HOME_REPLY_MAX_BYTES = 256 * 1024;
/** Deadline of a list, including the per-row `stat` reconciliation. */
export const OFFICE_HOME_LIST_TIMEOUT_MS = 10_000;
export const OFFICE_HOME_TIMEOUT_MS = 10_000;
/** Bridge requests one app may have in flight at once. */
export const OFFICE_HOME_BRIDGE_MAX_IN_FLIGHT = 4;

export const OfficeAppSchema = z.enum(["docs", "sheets"]);
export type OfficeApp = z.infer<typeof OfficeAppSchema>;

export const OfficeSourceSchema = z.enum(["this_computer", "matrix_home", "drive", "org_drive", "shared"]);
export type OfficeSource = z.infer<typeof OfficeSourceSchema>;

export const OfficeHomeViewSchema = z.enum(["recent", "pinned", "shared", "org", "trash"]);
export type OfficeHomeView = z.infer<typeof OfficeHomeViewSchema>;

export const OFFICE_CELL_REF = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;

export const OfficeAnchorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("paragraph"), index: z.int().min(0).max(1_000_000), label: z.string().max(120) }),
  z.strictObject({ kind: z.literal("cell"), sheet: z.string().min(1).max(31), ref: z.string().regex(OFFICE_CELL_REF), label: z.string().max(120) }),
]);
export type OfficeAnchor = z.infer<typeof OfficeAnchorSchema>;

export const OfficeActorSchema = z.strictObject({
  kind: z.enum(["owner", "agent", "member"]),
  label: z.string().max(80),
});
export type OfficeActor = z.infer<typeof OfficeActorSchema>;

export const OfficeHomeItemSchema = z.strictObject({
  id: z.uuid(),
  app: OfficeAppSchema,
  path: AppFilePathSchema,
  name: z.string().max(255),
  source: OfficeSourceSchema,
  sourceLabel: z.string().max(80),
  lastOpenedAt: z.iso.datetime(),
  lastEditedAt: z.iso.datetime().nullable(),
  lastEditedBy: OfficeActorSchema.nullable(),
  pinnedAt: z.iso.datetime().nullable(),
  anchor: OfficeAnchorSchema.nullable(),
  revisionCount: z.int().min(0).nullable(),
  trackChanges: z.boolean().nullable(),
  state: z.enum(["ok", "missing"]),
  revision: z.int().min(1),
});
export type OfficeHomeItem = z.infer<typeof OfficeHomeItemSchema>;

/** An opaque keyset cursor; the server decodes and re-validates it on every call. */
export const OfficeHomeCursorSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);

export const OfficeHomeListRequestSchema = z.strictObject({
  app: OfficeAppSchema,
  view: OfficeHomeViewSchema,
  source: OfficeSourceSchema.optional(),
  cursor: OfficeHomeCursorSchema.optional(),
  limit: z.int().min(1).max(OFFICE_HOME_PAGE_MAX).default(OFFICE_HOME_PAGE_DEFAULT),
});
export type OfficeHomeListRequest = z.input<typeof OfficeHomeListRequestSchema>;

/** A count the server could not establish is `null`; a client renders no number for it, never 0. */
const CountSchema = z.int().min(0).nullable();
export const OfficeHomeCountsSchema = z.strictObject({ pinned: CountSchema, shared: CountSchema, org: CountSchema, trash: CountSchema });
export type OfficeHomeCounts = z.infer<typeof OfficeHomeCountsSchema>;

export const OfficeHomeListResponseSchema = z.strictObject({
  items: z.array(OfficeHomeItemSchema).max(OFFICE_HOME_PAGE_MAX),
  nextCursor: OfficeHomeCursorSchema.nullable(),
  counts: OfficeHomeCountsSchema,
  /**
   * An opaque version of the app's whole pinned list, the same on every view
   * and page. Two replies carry the same value exactly when the pinned rows
   * and their order were the same at both reads; compare for equality only.
   * A client paging a list restarts from the first page when it changes.
   */
  pinsVersion: z.string().min(1).max(64),
  asOf: z.iso.datetime(),
});
export type OfficeHomeListResponse = z.infer<typeof OfficeHomeListResponseSchema>;

/**
 * What a touch records:
 * - `open` (the default): the file was opened. The row moves to the top of
 *   Recent and is created when missing; `anchor` is stored when given, and
 *   `edited: true` also records an owner edit.
 * - `anchor`: where the owner left the file. Only the `anchor` (required) of a
 *   row already on the home changes; nothing is reordered or created, and a
 *   file that is not on the home (or was removed from it) answers `not_found`.
 * - `save`: the file was saved. The edit time and who edited are recorded;
 *   nothing is reordered. A file that is not on the home yet gets its row.
 */
export const OfficeHomeTouchIntentSchema = z.enum(["open", "anchor", "save"]);
export type OfficeHomeTouchIntent = z.infer<typeof OfficeHomeTouchIntentSchema>;

export const OfficeHomeTouchRequestSchema = z.strictObject({
  app: OfficeAppSchema,
  path: AppFilePathSchema,
  source: OfficeSourceSchema.default("matrix_home"),
  anchor: OfficeAnchorSchema.optional(),
  intent: OfficeHomeTouchIntentSchema.default("open"),
  /** Read only with `intent: "open"`: the open also changed the file. */
  edited: z.boolean().default(false),
  /** When the edit was written (ISO); a late report of an older write never replaces a newer edit. */
  editedAt: z.iso.datetime().optional(),
});
export type OfficeHomeTouchRequest = z.input<typeof OfficeHomeTouchRequestSchema>;

export const OfficeHomePinRequestSchema = z.strictObject({
  app: OfficeAppSchema,
  id: z.uuid(),
  pinned: z.boolean(),
  baseRevision: z.int().min(1),
});
export type OfficeHomePinRequest = z.infer<typeof OfficeHomePinRequestSchema>;

export const OfficeHomeRemoveRequestSchema = z.strictObject({
  app: OfficeAppSchema,
  id: z.uuid(),
  baseRevision: z.int().min(1),
  /**
   * The caller's id for one removal. A remove answered `unavailable` may still have committed:
   * the same request sent again answers the committed revision. A restore ignores it.
   */
  opId: z.uuid().optional(),
});
export type OfficeHomeRemoveRequest = z.infer<typeof OfficeHomeRemoveRequestSchema>;

export const OfficeHomeImportEntrySchema = z.strictObject({
  path: AppFilePathSchema,
  openedAt: z.iso.datetime(),
  source: OfficeSourceSchema.optional(),
});
export const OfficeHomeImportRequestSchema = z.strictObject({
  app: OfficeAppSchema,
  entries: z.array(OfficeHomeImportEntrySchema).max(OFFICE_HOME_IMPORT_MAX),
});
export type OfficeHomeImportRequest = z.infer<typeof OfficeHomeImportRequestSchema>;

export const OfficeHomeItemReplySchema = z.strictObject({ item: OfficeHomeItemSchema });
export const OfficeHomeImportReplySchema = z.strictObject({ imported: z.int().min(0).max(OFFICE_HOME_IMPORT_MAX) });
export const OfficeHomeRemoveReplySchema = z.strictObject({ removed: z.literal(true), revision: z.int().min(1) });

/** A thumbnail of the file's current version; the server keys its cache by the file's version. */
export const OfficeThumbnailRequestSchema = z.strictObject({ app: z.enum(["docs", "sheets"]), path: AppFilePathSchema });

const ThumbnailLineSchema = z.strictObject({ role: z.enum(["title", "heading", "body"]), width: z.number().min(0).max(1) });
export const OfficeThumbnailSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("document"),
    lines: z.array(ThumbnailLineSchema).max(16),
    revisionCount: z.int().min(0).nullable(),
    trackChanges: z.boolean().nullable(),
  }),
  z.strictObject({
    kind: z.literal("sheet"),
    cols: z.int().min(0).max(8),
    rows: z.int().min(0).max(12),
    /** One `0`/`1` character per cell, row-major. */
    filled: z.string().max(96).regex(/^[01]*$/),
    headerRow: z.boolean(),
  }),
]);
export type OfficeThumbnail = z.infer<typeof OfficeThumbnailSchema>;
export const OfficeThumbnailReplySchema = z.strictObject({ thumbnail: OfficeThumbnailSchema });

export const OfficeHomeChangedEventSchema = z.strictObject({
  type: z.literal("office.home.changed"),
  app: OfficeAppSchema,
  revision: z.int().min(1),
  at: z.iso.datetime(),
});
export type OfficeHomeChangedEvent = z.infer<typeof OfficeHomeChangedEventSchema>;

// ------------------------------------------------------------------ errors

/**
 * `conflict` means the row changed elsewhere and a retry on the fresh revision
 * can work. `limit` means the home is at a cap (a pin past
 * {@link OFFICE_HOME_MAX_PINNED}); a retry cannot work until the owner frees
 * room. Each code has its own status, so a host that only sees the status
 * still names the right code.
 */
export const OFFICE_HOME_ERROR_CODES = ["invalid_request", "forbidden", "not_found", "conflict", "limit", "too_large", "unavailable", "internal"] as const;
export const OfficeHomeErrorCodeSchema = z.enum(OFFICE_HOME_ERROR_CODES);
export type OfficeHomeErrorCode = z.infer<typeof OfficeHomeErrorCodeSchema>;

export const OFFICE_HOME_ERROR_STATUS: Record<OfficeHomeErrorCode, 400 | 403 | 404 | 409 | 413 | 422 | 503 | 500> = {
  invalid_request: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  limit: 422,
  too_large: 413,
  unavailable: 503,
  internal: 500,
};

export const OFFICE_HOME_ERROR_MESSAGES: Record<OfficeHomeErrorCode, string> = {
  invalid_request: "The request is not valid",
  forbidden: "Not allowed",
  not_found: "Not found",
  conflict: "Changed elsewhere",
  limit: "The limit is reached",
  too_large: "The request is too large",
  unavailable: "Office home is unavailable",
  internal: "Something went wrong",
};

export const OfficeHomeErrorBodySchema = z.strictObject({
  error: z.strictObject({ code: OfficeHomeErrorCodeSchema, message: z.string().max(200) }),
});
export function officeHomeErrorBody(code: OfficeHomeErrorCode): z.infer<typeof OfficeHomeErrorBodySchema> {
  return { error: { code, message: OFFICE_HOME_ERROR_MESSAGES[code] } };
}

export function officeHomeErrorCodeForStatus(status: number): OfficeHomeErrorCode {
  for (const code of OFFICE_HOME_ERROR_CODES) if (OFFICE_HOME_ERROR_STATUS[code] === status) return code;
  return "unavailable";
}

// ------------------------------------------------------------------ bridge

/** The app inputs of `POST /api/bridge/office`. The host binds `app`; an app never names another. */
export const OfficeBridgeInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("home.list"), view: OfficeHomeViewSchema, source: OfficeSourceSchema.optional(), cursor: OfficeHomeCursorSchema.optional(), limit: z.int().min(1).max(OFFICE_HOME_PAGE_MAX).optional() }),
  z.strictObject({ kind: z.literal("home.touch"), path: AppFilePathSchema, source: OfficeSourceSchema.optional(), anchor: OfficeAnchorSchema.optional(), intent: OfficeHomeTouchIntentSchema.optional(), edited: z.boolean().optional(), editedAt: z.iso.datetime().optional() }),
  z.strictObject({ kind: z.literal("home.pin"), id: z.uuid(), pinned: z.boolean(), baseRevision: z.int().min(1) }),
  z.strictObject({ kind: z.literal("home.remove"), id: z.uuid(), baseRevision: z.int().min(1), opId: z.uuid().optional() }),
  z.strictObject({ kind: z.literal("home.restore"), id: z.uuid(), baseRevision: z.int().min(1) }),
  z.strictObject({ kind: z.literal("home.import"), entries: z.array(OfficeHomeImportEntrySchema).max(OFFICE_HOME_IMPORT_MAX) }),
  z.strictObject({ kind: z.literal("thumbnail"), path: AppFilePathSchema }),
]);
export type OfficeBridgeInput = z.infer<typeof OfficeBridgeInputSchema>;
export type OfficeBridgeKind = OfficeBridgeInput["kind"];

/** The office apps that may ask whether the office home is on (Calendar and Mail have no files to list). */
export const OfficeSuiteAppSchema = z.enum(["docs", "sheets", "calendar", "mail"]);
export type OfficeSuiteApp = z.infer<typeof OfficeSuiteAppSchema>;

/**
 * Whether `studio_v2_office` is on for this host. `{ enabled: false }` is the
 * gateway's decision (flag or kill switch); a rejection is a failure to ask,
 * never "off". swarm-stub: MatrixOS.features from WS-2; apps prefer the
 * snapshot when the host provides it, and this kind retires with it.
 */
export const OfficeHomeEnabledInputSchema = z.strictObject({ kind: z.literal("home.enabled") });
export const OfficeHomeEnabledReplySchema = z.strictObject({ enabled: z.boolean() });

export const OfficeBridgeRequestSchema = z.union([
  z.strictObject({ app: OfficeAppSchema, input: z.union([OfficeBridgeInputSchema, OfficeHomeEnabledInputSchema]) }),
  z.strictObject({ app: z.enum(["calendar", "mail"]), input: OfficeHomeEnabledInputSchema }),
]);
export type OfficeBridgeRequest = z.infer<typeof OfficeBridgeRequestSchema>;
/** Every input an office app may send, including `home.enabled`. */
export const OfficeBridgeAnyInputSchema = z.union([OfficeBridgeInputSchema, OfficeHomeEnabledInputSchema]);
export type OfficeBridgeAnyInput = z.infer<typeof OfficeBridgeAnyInputSchema>;

export const OFFICE_BRIDGE_REPLY_SCHEMAS = {
  "home.enabled": OfficeHomeEnabledReplySchema,
  "home.list": OfficeHomeListResponseSchema,
  "home.touch": OfficeHomeItemReplySchema,
  "home.pin": OfficeHomeItemReplySchema,
  "home.remove": OfficeHomeRemoveReplySchema,
  "home.restore": OfficeHomeItemReplySchema,
  "home.import": OfficeHomeImportReplySchema,
  thumbnail: OfficeThumbnailReplySchema,
} as const satisfies Record<OfficeBridgeAnyKind, z.ZodType>;
export type OfficeBridgeAnyKind = OfficeBridgeAnyInput["kind"];

export function officeBridgeRequestBytes(kind: OfficeBridgeAnyKind): number {
  return kind === "home.import" ? OFFICE_HOME_IMPORT_MAX_BYTES : OFFICE_HOME_REQUEST_MAX_BYTES;
}

export class OfficeHomeBridgeError extends Error {
  constructor(readonly code: OfficeHomeErrorCode) {
    super(OFFICE_HOME_ERROR_MESSAGES[code]);
    this.name = "OfficeHomeBridgeError";
  }
}

export function isOfficeHomeBridgeError(error: unknown): error is OfficeHomeBridgeError {
  return error instanceof Error && error.name === "OfficeHomeBridgeError"
    && OFFICE_HOME_ERROR_CODES.includes((error as { code?: OfficeHomeErrorCode }).code as OfficeHomeErrorCode);
}

/**
 * The typed `MatrixOS.officeHome` client both hosts expose. `invoke` posts one
 * bridge input (the host binds the app) and resolves with the reply body or an
 * error body; replies are validated here, so a malformed reply never reaches
 * the app as data.
 */
export function createOfficeHomeClient(invoke: (input: OfficeBridgeAnyInput) => Promise<unknown>) {
  async function call<K extends OfficeBridgeAnyKind>(input: Extract<OfficeBridgeAnyInput, { kind: K }>): Promise<z.infer<(typeof OFFICE_BRIDGE_REPLY_SCHEMAS)[K]>> {
    const parsed = OfficeBridgeAnyInputSchema.safeParse(input);
    if (!parsed.success) throw new OfficeHomeBridgeError("invalid_request");
    let reply: unknown;
    try { reply = await invoke(parsed.data); }
    catch (error: unknown) {
      if (isOfficeHomeBridgeError(error)) throw error;
      throw new OfficeHomeBridgeError("unavailable");
    }
    const failure = OfficeHomeErrorBodySchema.safeParse(reply);
    if (failure.success) throw new OfficeHomeBridgeError(failure.data.error.code);
    const schema = OFFICE_BRIDGE_REPLY_SCHEMAS[input.kind] as z.ZodType;
    const ok = schema.safeParse(reply);
    if (!ok.success) throw new OfficeHomeBridgeError("unavailable");
    return ok.data as z.infer<(typeof OFFICE_BRIDGE_REPLY_SCHEMAS)[K]>;
  }
  return Object.freeze({
    enabled: () => call<"home.enabled">({ kind: "home.enabled" }),
    list: (request: { view: OfficeHomeView; source?: OfficeSource; cursor?: string; limit?: number }) =>
      call<"home.list">({ kind: "home.list", ...request }),
    touch: (request: { path: string; source?: OfficeSource; anchor?: OfficeAnchor; intent?: OfficeHomeTouchIntent; edited?: boolean; editedAt?: string }) =>
      call<"home.touch">({ kind: "home.touch", ...request }),
    pin: (request: { id: string; pinned: boolean; baseRevision: number }) => call<"home.pin">({ kind: "home.pin", ...request }),
    remove: (request: { id: string; baseRevision: number; opId?: string }) => call<"home.remove">({ kind: "home.remove", ...request }),
    restore: (request: { id: string; baseRevision: number }) => call<"home.restore">({ kind: "home.restore", ...request }),
    import: (entries: z.infer<typeof OfficeHomeImportEntrySchema>[]) => call<"home.import">({ kind: "home.import", entries }),
    thumbnail: (path: string) => call<"thumbnail">({ kind: "thumbnail", path }),
  });
}
export type OfficeHomeClient = ReturnType<typeof createOfficeHomeClient>;
