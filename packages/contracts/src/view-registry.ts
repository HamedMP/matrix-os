import { z } from "zod/v4";

/**
 * The open view registry (spec 2773 V1-V4). A view is a whole-screen shell:
 * the three built-ins, first-party skins, and sandboxed views from apps.
 * Views share product state (chats, terminals, apps); each keeps one bounded
 * state slot of its own.
 */
export const INSTALLED_VIEW_ID_PATTERN = /^view:([a-z0-9][a-z0-9-]{0,63})\.([a-z0-9-]{1,48})$/;
export const VIEW_ID_PATTERN = new RegExp(`^(?:studio|desktop|canvas|${INSTALLED_VIEW_ID_PATTERN.source.slice(1, -1)})$`);
export const ViewIdSchema = z.string().max(118).regex(VIEW_ID_PATTERN);
export type ViewId = z.infer<typeof ViewIdSchema>;

/** Picker order (V1): Studio, Canvas, Desktop. */
export const BUILTIN_VIEW_IDS = ["studio", "canvas", "desktop"] as const;
export type BuiltinViewId = (typeof BUILTIN_VIEW_IDS)[number];
export const XP_CLASSIC_VIEW_ID = "view:matrix.xp-classic";
export const WIN11_VIEW_ID = "view:matrix.win11";
export const FIRST_PARTY_VIEW_IDS = [XP_CLASSIC_VIEW_ID, WIN11_VIEW_ID] as const;
export const DEFAULT_VIEW_ID: BuiltinViewId = "studio";

/** Shortcuts from frame 8.4: ⌃⌘1 Desktop, ⌃⌘2 Canvas, ⌃⌘3 Studio. */
export const BUILTIN_VIEW_SHORTCUTS: Readonly<Record<BuiltinViewId, string>> = Object.freeze({
  desktop: "Ctrl+Meta+1", canvas: "Ctrl+Meta+2", studio: "Ctrl+Meta+3",
});

export function isBuiltinViewId(value: unknown): value is BuiltinViewId {
  return typeof value === "string" && (BUILTIN_VIEW_IDS as readonly string[]).includes(value);
}

/**
 * Reads a stored or legacy view choice. The old `style` values and OS-view
 * modes map onto the registry; anything else becomes `fallback`.
 */
export function normalizeViewId(value: unknown, fallback: ViewId = DEFAULT_VIEW_ID): ViewId {
  if (typeof value !== "string") return fallback;
  const legacy: Record<string, ViewId> = { winxp: XP_CLASSIC_VIEW_ID, xp: XP_CLASSIC_VIEW_ID, "xp-classic": XP_CLASSIC_VIEW_ID, win11: WIN11_VIEW_ID };
  const mapped = legacy[value] ?? value;
  return ViewIdSchema.safeParse(mapped).success ? mapped : fallback;
}

export const ViewTierSchema = z.enum(["builtin", "first_party", "sandboxed"]);
export type ViewTier = z.infer<typeof ViewTierSchema>;
export const ViewStatusSchema = z.enum(["ready", "disabled", "killed", "crashed", "update_available"]);
export type ViewStatus = z.infer<typeof ViewStatusSchema>;

const SafeText = (max: number) => z.string().min(1).max(max).refine((text) => !/[\p{Cc}\p{Cf}]/u.test(text));

export const ViewSummarySchema = z.object({
  id: ViewIdSchema,
  title: SafeText(64),
  description: SafeText(120),
  /** A shipped icon name, never a URL. */
  icon: z.string().regex(/^[a-z0-9-]{1,48}$/),
  tier: ViewTierSchema,
  publisher: SafeText(64),
  publisherVerified: z.boolean(),
  version: z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  /** Granted scopes with their registry titles. */
  permissions: z.array(z.object({ scope: z.string().max(64), title: SafeText(120) })).max(64),
  state: ViewStatusSchema,
  /** A skin restyles windows (XP Classic, Win11); others are layouts. */
  skin: z.boolean(),
  /** Why Matrix stopped this view (B6 kill list); set only with state "killed". */
  killReason: z.enum(["security", "abuse", "broken", "policy"]).optional(),
  shortcut: z.string().max(32).optional(),
});
export type ViewSummary = z.infer<typeof ViewSummarySchema>;

export const MAX_LISTED_VIEWS = 200;

/** Views Matrix refuses to launch (spec 2773 B6): a platform-hosted list until the Store serves one. */
export const MAX_KILLED_VIEWS = 1_000;
export const ViewKillListSchema = z.object({
  version: z.literal(1),
  views: z.array(z.object({ id: ViewIdSchema, reason: z.enum(["security", "abuse", "broken", "policy"]) })).max(MAX_KILLED_VIEWS),
});
export type ViewKillList = z.infer<typeof ViewKillListSchema>;
export const ViewListSchema = z.object({
  items: z.array(ViewSummarySchema).max(MAX_LISTED_VIEWS),
  /** Views whose manifest was refused, with a fixed reason, so a broken view is visible rather than silently missing. */
  excluded: z.array(z.object({ app: z.string().max(64), reason: z.enum(["invalid_contribution", "duplicate_id", "too_many"]) })).max(MAX_LISTED_VIEWS),
});
export type ViewList = z.infer<typeof ViewListSchema>;

/** `contributes.views` entries in an app's matrix.json (≤ 4 per app). */
export const MAX_VIEW_CONTRIBUTIONS = 4;
export const ViewContributionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,48}$/),
  title: SafeText(64),
  description: SafeText(120).optional(),
  /** Entry document inside the app, for example `view.html`. */
  entry: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,127}$/).refine((path) => !path.split("/").includes("..")),
  icon: z.string().regex(/^[a-z0-9-]{1,48}$/).optional(),
  skin: z.boolean().optional(),
});
export type ViewContribution = z.infer<typeof ViewContributionSchema>;

/** One state slot per view (V4). */
export const MAX_VIEW_STATE_BYTES = 256 * 1024;
export const MAX_VIEW_SLOTS_PER_OWNER = 64;
export const ViewStateDocumentSchema = z.record(z.string().max(128), z.unknown());
export const ViewStateSchema = z.object({
  view: ViewIdSchema,
  revision: z.number().int().min(0),
  document: ViewStateDocumentSchema,
  updatedAt: z.string().datetime().nullable(),
});
export type ViewState = z.infer<typeof ViewStateSchema>;

export function viewStateBytes(document: unknown): number {
  return new TextEncoder().encode(JSON.stringify(document)).byteLength;
}

/** The built-in and first-party entries, before per-owner enabled state. */
export const BUILTIN_VIEW_SUMMARIES: readonly Omit<ViewSummary, "enabled" | "isDefault" | "state">[] = Object.freeze([
  { id: "studio", title: "Studio", description: "Projects, terminals and chats", icon: "studio", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", permissions: [], skin: false, shortcut: BUILTIN_VIEW_SHORTCUTS.studio },
  { id: "canvas", title: "Canvas", description: "Free-form workspace", icon: "canvas", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", permissions: [], skin: false, shortcut: BUILTIN_VIEW_SHORTCUTS.canvas },
  { id: "desktop", title: "Desktop", description: "Windows and dock", icon: "desktop", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", permissions: [], skin: false, shortcut: BUILTIN_VIEW_SHORTCUTS.desktop },
  { id: XP_CLASSIC_VIEW_ID, title: "XP Classic", description: "A classic desktop skin", icon: "xp-classic", tier: "first_party", publisher: "Matrix", publisherVerified: true, version: "1.0.0", permissions: [], skin: true },
  { id: WIN11_VIEW_ID, title: "Win11", description: "A modern desktop skin", icon: "win11", tier: "first_party", publisher: "Matrix", publisherVerified: true, version: "1.0.0", permissions: [], skin: true },
]);

export type ViewLaunchRefusal = "killed" | "crashed" | "disabled" | "missing";

/**
 * Which view a host opens for a requested id (spec 2773 B6, V7): the request
 * when it is listed, enabled and not killed or crashed; otherwise the default
 * view, with why. Built-ins launch before the list arrives.
 */
export function resolveLaunchView(list: ViewList | null, requested: unknown): { id: ViewId; refused: ViewLaunchRefusal | null; killReason?: ViewSummary["killReason"] } {
  const id = normalizeViewId(requested);
  if (list === null) return isBuiltinViewId(id) ? { id, refused: null } : { id: DEFAULT_VIEW_ID, refused: "missing" };
  const view = list.items.find((item) => item.id === id);
  if (!view) return { id: DEFAULT_VIEW_ID, refused: id === DEFAULT_VIEW_ID ? null : "missing" };
  if (view.state === "killed") return { id: DEFAULT_VIEW_ID, refused: "killed", ...(view.killReason ? { killReason: view.killReason } : {}) };
  if (view.state === "crashed") return { id: DEFAULT_VIEW_ID, refused: "crashed" };
  if (!view.enabled) return { id: DEFAULT_VIEW_ID, refused: "disabled" };
  return { id, refused: null };
}

/** Installing a sandboxed view from Git (spec 2773 V5, B5): preview, then commit with the scopes left on. */
export const VIEW_INSTALL_PREVIEW_TTL_MS = 10 * 60 * 1000;
export const ViewInstallSourceSchema = z.strictObject({
  git: z.string().min(1).max(300),
  ref: z.string().max(100).optional(),
});
export const ViewInstallPreviewSchema = z.object({
  previewId: z.string().regex(/^vip_[a-z0-9]{24}$/),
  expiresAt: z.string().max(40),
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  title: SafeText(64),
  publisher: SafeText(64),
  version: z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/),
  /** The pinned commit. */
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  /** SHA-256 over the prebuilt files, checked again at commit. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  views: z.array(z.object({ id: ViewIdSchema, title: SafeText(64) })).min(1).max(MAX_VIEW_CONTRIBUTIONS),
  /** `granted`: the installed version already has it (updates start with exactly these on); a new scope always starts off. */
  permissions: z.array(z.object({ scope: z.string().max(64), title: SafeText(120), risky: z.boolean(), granted: z.boolean().optional() })).max(64),
  /** Present when this replaces an installed version (B6). */
  update: z.object({ fromVersion: z.string().max(32), fromCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable() }).optional(),
});
export type ViewInstallPreview = z.infer<typeof ViewInstallPreviewSchema>;
export const ViewInstallResultSchema = z.object({
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  views: z.array(ViewIdSchema).min(1).max(MAX_VIEW_CONTRIBUTIONS),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  scopes: z.array(z.string().max(64)).max(64),
});
export type ViewInstallResult = z.infer<typeof ViewInstallResultSchema>;

/** Uninstall keeps the files for 10 minutes so Undo can bring the view back (spec 2773 E5). */
export const VIEW_UNDO_TTL_MS = 10 * 60 * 1000;
export const ViewUninstallResultSchema = z.object({
  view: ViewIdSchema,
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  undo: z.object({ token: z.string().regex(/^vun_[a-z0-9]{24}$/), expiresAt: z.string().max(40) }),
});
export type ViewUninstallResult = z.infer<typeof ViewUninstallResultSchema>;
