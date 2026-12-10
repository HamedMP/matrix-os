import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";

// Same ids as `TerminalRefSchema` in `@matrix-os/contracts` (kept local so this subpath stays small).
const TerminalRefSchema = z.strictObject({
  workspaceId: z.string().regex(/^tws_[0-9a-f]{32}$/),
  tabId: z.string().regex(/^tt_[0-9a-f]{32}$/),
});

/** The core built-ins every renderer handles; other workstreams add their own (`__brain__`, `__discover__`). */
export const STUDIO_BUILTIN_PATHS = ["__terminal__", "__file-browser__", "__chat__", "__preview-window__"] as const;
export const STUDIO_BUILTIN_PATH_PATTERN = /^__[a-z0-9-]+__$/;
/** Retired surfaces are refused everywhere (`__workspace__`, AGENTS.md "Workspace Canvas is retired"). */
export const STUDIO_RETIRED_BUILTIN_PATHS = ["__workspace__"] as const;

export function isStudioBuiltinPath(value: unknown): value is StudioBuiltinPath {
  return typeof value === "string" && value.length <= 64 && STUDIO_BUILTIN_PATH_PATTERN.test(value)
    && !(STUDIO_RETIRED_BUILTIN_PATHS as readonly string[]).includes(value);
}

export const StudioBuiltinPathSchema = z.string().max(64).refine(isStudioBuiltinPath, "Invalid built-in path");
export type StudioBuiltinPath = string;

const PARAM_KEY = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
const PARAM_SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const PARAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_HOME_RELATIVE_FOLDER = 1024;

/**
 * A canonical folder relative to the owner's home: "" (home) or "/"-separated segments with no leading "/", no empty,
 * "." or ".." part, no backslash, NUL or control character, at most 1024 characters. The one rule for folder paths in
 * tab refs and in UI replies (`safeHomeRelativeFolder` in @matrix-os/ui/studio uses it).
 */
export function isHomeRelativeFolderPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value === "") return true;
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses.
  if (value.length > MAX_HOME_RELATIVE_FOLDER || value.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function isBuiltinParamValue(key: string, value: string): boolean {
  // Exactly one key carries a folder (the folder page, `__folder__`); every other key stays a slug or a UUID.
  if (key === "path") return isHomeRelativeFolderPath(value);
  return value.length <= 80 && (PARAM_SLUG.test(value) || PARAM_UUID.test(value));
}

/**
 * Bounded built-in params (≤ 8 keys): a safe slug or a UUID, e.g. `{ organizationId }` for `__team__`, except `path`,
 * a canonical home-relative folder (`isHomeRelativeFolderPath`).
 */
export const StudioBuiltinParamsSchema = z.record(z.string().regex(PARAM_KEY), z.string().max(MAX_HOME_RELATIVE_FOLDER))
  .refine((params) => Object.keys(params).length <= 8, "At most 8 params")
  .refine((params) => Object.entries(params).every(([key, value]) => isBuiltinParamValue(key, value)), "Invalid param value");
export type StudioBuiltinParams = z.infer<typeof StudioBuiltinParamsSchema>;

const SafeId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const STUDIO_SHARED_RESOURCE_KINDS = ["chat", "terminal", "project", "folder", "file"] as const;
const AppPath = z.string().min(1).max(256).refine((p) => !p.includes("..") && !p.startsWith("/") && !p.startsWith("__"), "Invalid app path");

export const StudioTabRefSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("terminal"), computerId: StudioComputerIdSchema, terminal: TerminalRefSchema }),
  z.strictObject({ kind: z.literal("chat"), computerId: StudioComputerIdSchema, chatId: SafeId }),
  z.strictObject({ kind: z.literal("app"), computerId: StudioComputerIdSchema, path: AppPath }),
  z.strictObject({ kind: z.literal("computer"), computerId: StudioComputerIdSchema }),
  z.strictObject({ kind: z.literal("project"), computerId: StudioComputerIdSchema, projectId: SafeId }),
  z.strictObject({ kind: z.literal("builtin"), computerId: StudioComputerIdSchema, path: StudioBuiltinPathSchema, instance: SafeId.optional(), params: StudioBuiltinParamsSchema.optional() }),
  // ENG-767: a resource another owner shared, reached by scope on that owner's runtime, so no computerId. The rest is
  // the directory locator restore reauthorizes against (owner + runtime + generation; WS-11 §19).
  z.strictObject({
    kind: z.literal("shared"),
    resourceKind: z.enum(STUDIO_SHARED_RESOURCE_KINDS),
    scopeId: z.uuid(),
    runtimeId: SafeId,
    ownerId: SafeId,
    authorityGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    terminalIncarnation: SafeId.optional(),
  }),
]);
export type StudioTabRef = z.infer<typeof StudioTabRefSchema>;
export type StudioSharedTabRef = Extract<StudioTabRef, { kind: "shared" }>;
/** Every ref that names its computer (all but `shared`). */
export type StudioComputerTabRef = Exclude<StudioTabRef, { kind: "shared" }>;

/** The computer a ref is on; null for a shared ref (another owner's runtime, reached by scope, never a local computer). */
export function studioRefComputerId(ref: StudioTabRef): string | null {
  return ref.kind === "shared" ? null : ref.computerId;
}
export type StudioTabKind = StudioTabRef["kind"];

/** One stable key per surface instance, so opening a row focuses its existing tab (R10). */
export function studioTabKey(ref: StudioTabRef): string {
  switch (ref.kind) {
    case "terminal": return `terminal|${ref.computerId}|${ref.terminal.workspaceId}|${ref.terminal.tabId}`;
    case "chat": return `chat|${ref.computerId}|${ref.chatId}`;
    case "app": return `app|${ref.computerId}|${ref.path}`;
    case "computer": return `computer|${ref.computerId}`;
    case "project": return `project|${ref.computerId}|${ref.projectId}`;
    case "builtin": {
      // Values are URI-encoded so a folder named "a&path=b" can't collide; slugs and UUIDs encode to themselves.
      const params = ref.params ? Object.keys(ref.params).sort().map((k) => `${k}=${encodeURIComponent(ref.params![k]!)}`).join("&") : "";
      return `builtin|${ref.computerId}|${ref.path}|${ref.instance ?? ""}|${params}`;
    }
    // One scope per resource: a restore with a newer generation or runtime reopens the same tab.
    case "shared": return `shared|${ref.scopeId}`;
    default: {
      const never: never = ref;
      return never;
    }
  }
}
