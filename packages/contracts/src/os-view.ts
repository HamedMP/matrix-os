import { z } from "zod/v4";

/** Web offers all three; Electron Desktop and Native Mobile persist only Desktop and Canvas (spec 2797 rollout). */
export const OS_VIEW_MODES = ["desktop", "canvas", "blackboard"] as const;
export type OsViewMode = (typeof OS_VIEW_MODES)[number];

export const OS_VIEW_LABELS: Readonly<Record<OsViewMode, "Desktop" | "Canvas" | "Blackboard">> = {
  desktop: "Desktop",
  canvas: "Canvas",
  blackboard: "Blackboard",
};

export const OS_VIEW_DESTINATION_PATHS: Readonly<Record<OsViewMode, string>> = {
  desktop: "__os-view-desktop__",
  canvas: "__os-view-canvas__",
  blackboard: "__os-view-blackboard__",
};

export const OS_VIEW_FIXED_APP_APPEARANCES = {
  canvas: {
    icon: "layout-grid",
    iconSource: "fixed",
    background: "#0E3422",
    foreground: "#BED77B",
  },
  desktop: {
    icon: "monitor",
    iconSource: "fixed",
    background: "#0E3422",
    foreground: "#BED77B",
  },
  blackboard: {
    icon: "sparkles",
    iconSource: "fixed",
    background: "#0B0B0A",
    foreground: "#E8805C",
  },
  chat: {
    icon: "message-square",
    iconSource: "fixed",
    background: "var(--surface-error-emphasis, #BA5236)",
    foreground: "white",
  },
  terminal: {
    icon: "square-terminal",
    iconSource: "fixed",
    background: "var(--surface-warning-emphasis, #E0AA52)",
    foreground: "white",
  },
  files: {
    icon: "folder-tree",
    iconSource: "fixed",
    background: "var(--surface-brand-emphasis, #748E59)",
    foreground: "white",
  },
  editor: { icon: "file-pen", iconSource: "fixed", background: "#4D7FA8", foreground: "white" },
  vscode: { icon: "code", iconSource: "app", background: "#FFFEFC", foreground: "#007ACC" },
  settings: {
    icon: "settings",
    iconSource: "fixed",
    background: "var(--surface-neutral-emphasis, #6B7280)",
    foreground: "white",
  },
  plugins: { icon: "blocks", iconSource: "fixed", background: "#7C6DB4", foreground: "white" },
  browser: {
    icon: "globe",
    iconSource: "fixed",
    background: "var(--surface-info-emphasis, #3B85BA)",
    foreground: "white",
  },
  "cloud-desktop": { icon: "monitor", iconSource: "fixed", background: "#0E3422", foreground: "#BED77B" },
  notes: {
    icon: "notebook",
    iconSource: "app",
    background: "var(--surface-purple-emphasis, #8B6BB1)",
    foreground: "white",
  },
  whiteboard: { icon: "brush", iconSource: "app", background: "#D46A92", foreground: "white" },
} as const;

export const OS_VIEW_CREATE_APP_APPEARANCE = {
  background: "var(--accent)",
  foreground: "white",
} as const;

export type OsViewFixedAppId = keyof typeof OS_VIEW_FIXED_APP_APPEARANCES;
export type OsViewFixedAppIcon = (typeof OS_VIEW_FIXED_APP_APPEARANCES)[OsViewFixedAppId]["icon"];

const OS_VIEW_FIXED_APP_ID_BY_PATH: Readonly<Record<string, OsViewFixedAppId>> = {
  "__os-view-canvas__": "canvas",
  "__os-view-desktop__": "desktop",
  "__os-view-blackboard__": "blackboard",
  __chat__: "chat",
  __terminal__: "terminal",
  "__file-browser__": "files",
  __editor__: "editor",
  __vscode__: "vscode",
  __settings__: "settings",
  __plugins__: "plugins",
  __browser__: "browser",
  "__cloud-desktop__": "cloud-desktop",
  __notes__: "notes",
  "apps/browser/index.html": "browser",
  "apps/browser/dist/index.html": "browser",
  "apps/notes/index.html": "notes",
  "apps/notes/dist/index.html": "notes",
  "apps/whiteboard/index.html": "whiteboard",
  "apps/whiteboard/dist/index.html": "whiteboard",
};

/** True for a built-in OS-view app (Chat, Files, Notes, Whiteboard, …): never one the owner made. */
export function isOsViewFixedAppPath(path: string): boolean {
  return Object.hasOwn(OS_VIEW_FIXED_APP_ID_BY_PATH, path);
}

export function osViewFixedAppAppearanceForPath(path: string) {
  const id = OS_VIEW_FIXED_APP_ID_BY_PATH[path];
  return id ? OS_VIEW_FIXED_APP_APPEARANCES[id] : undefined;
}

/** Bundled artwork is independent of runtime reachability and owner icon files. */
export function osViewBundledIconUrlForPath(path: string): string | undefined {
  if (path === "__cloud-desktop__") return "/system-app-icons/v3/desktop.png";
  if (path === "__create-app__") return "/system-app-icons/v2/create-app.png";
  const id = OS_VIEW_FIXED_APP_ID_BY_PATH[path];
  if (!id || id === "vscode") return undefined;
  return `/system-app-icons/v2/${id}.png`;
}

/** Explicit owner artwork is authoritative; bundled artwork fills missing selections. */
export function osViewUsesBundledArtworkForLegacyIcon(app: { path: string; iconUrl?: string }): boolean {
  // Filenames cannot distinguish replaced owner artwork from shipped bytes.
  return false;
}

export function osViewIconUrlForApp(
  app: { path: string; iconUrl?: string },
  bundledAssetBaseUrl?: string,
): string | undefined {
  if (app.iconUrl != null && !osViewUsesBundledArtworkForLegacyIcon(app)) return app.iconUrl;
  const bundledIconUrl = osViewBundledIconUrlForPath(app.path);
  return bundledIconUrl && bundledAssetBaseUrl
    ? `${bundledAssetBaseUrl.replace(/\/+$/, "")}${bundledIconUrl}`
    : bundledIconUrl;
}

export const DEFAULT_OS_VIEW_DESKTOP_APP_PATHS = Object.freeze([
  "__chat__",
  "__terminal__",
  "__file-browser__",
  "__editor__",
  "__vscode__",
  "__settings__",
  "__plugins__",
  "__browser__",
  "__cloud-desktop__",
  "apps/notes/index.html",
  "apps/whiteboard/index.html",
] as const);

/** Launcher entries that exist independently of the filesystem app catalog. */
export const OS_VIEW_PLACEABLE_BUILTIN_APPS = Object.freeze([
  { appId: "chat", name: "Chat", path: "__chat__" },
  { appId: "terminal", name: "Terminal", path: "__terminal__" },
  { appId: "files", name: "Files", path: "__file-browser__" },
  { appId: "editor", name: "Editor", path: "__editor__" },
  { appId: "vscode", name: "VS Code", path: "__vscode__" },
  { appId: "settings", name: "Settings", path: "__settings__" },
  { appId: "plugins", name: "Connect Apps", path: "__plugins__" },
  { appId: "browser", name: "Browser", path: "__browser__" },
  { appId: "notes", name: "Notes", path: "apps/notes/index.html" },
  { appId: "whiteboard", name: "Whiteboard", path: "apps/whiteboard/index.html" },
  { appId: "cloud-desktop", name: "Cloud desktop", path: "__cloud-desktop__" },
] as const);

const DEFAULT_DESKTOP_GRID = Object.freeze({
  startX: 20,
  startY: 20,
  columnWidth: 88,
  rowHeight: 92,
  columns: 2,
});

export const OS_VIEW_DESKTOP_GRID = Object.freeze({
  ...DEFAULT_DESKTOP_GRID,
  iconWidth: 64,
  iconHeight: 64,
  maxIcons: 512,
});

export interface OsViewCatalogPathRecord {
  path?: unknown;
  file?: unknown;
}

export interface OsViewDesktopBounds {
  /** Width available to desktop icons after shell chrome is reserved. */
  width: number;
  /** Height available to desktop icons after header and taskbar are reserved. */
  height: number;
}

export type OsViewDesktopAddResult = "added" | "already-present" | "desktop-full" | "failed";

export function clampOsViewContextMenuPoint(
  point: { x: number; y: number },
  viewport: { width: number; height: number },
  menu: { width: number; height: number } = { width: 256, height: 112 },
): { x: number; y: number } {
  const margin = 8;
  return {
    x: Math.max(margin, Math.min(point.x, viewport.width - menu.width - margin)),
    y: Math.max(margin, Math.min(point.y, viewport.height - menu.height - margin)),
  };
}

const OS_VIEW_DESKTOP_APP_PATH_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "apps/browser/index.html": "__browser__",
  "apps/browser/dist/index.html": "__browser__",
  "__notes__": "apps/notes/index.html",
  "apps/notes/dist/index.html": "apps/notes/index.html",
  "apps/whiteboard/dist/index.html": "apps/whiteboard/index.html",
});

export function normalizeOsViewDesktopAppPath(path: string): string {
  return OS_VIEW_DESKTOP_APP_PATH_ALIASES[path] ?? path;
}

function canonicalCatalogPathCandidate(value: unknown, fromFile: boolean): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  if (value.includes("\\") || value.includes("?") || value.includes("#") || value.includes("%")) return null;
  let path = value.trim().replace(/^\/+/, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (path.startsWith("files/")) path = path.slice("files/".length);
  if (fromFile && !path.startsWith("apps/")) path = `apps/${path}`;
  if (!path.startsWith("apps/") || !path.endsWith(".html")) return null;
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) return null;
  return normalizeOsViewDesktopAppPath(path);
}

/** Convert current and legacy /api/apps rows to the one persisted OS-view path. */
export function canonicalOsViewCatalogPath(record: OsViewCatalogPathRecord): string | null {
  return canonicalCatalogPathCandidate(record.path, false)
    ?? canonicalCatalogPathCandidate(record.file, true);
}

function desktopSlotsCollide(
  left: Pick<OsViewDesktopIcon, "x" | "y">,
  right: Pick<OsViewDesktopIcon, "x" | "y">,
): boolean {
  return Math.abs(left.x - right.x) < DEFAULT_DESKTOP_GRID.columnWidth
    && Math.abs(left.y - right.y) < DEFAULT_DESKTOP_GRID.rowHeight;
}

function validDesktopSlot(x: number, y: number, bounds: OsViewDesktopBounds): boolean {
  return x >= 0
    && y >= 0
    && x + OS_VIEW_DESKTOP_GRID.iconWidth <= bounds.width
    && y + OS_VIEW_DESKTOP_GRID.iconHeight <= bounds.height;
}

/** Find the first collision-free slot, filling downward before moving right. */
export function findOpenOsViewDesktopSlot(
  icons: readonly Pick<OsViewDesktopIcon, "x" | "y">[],
  bounds: OsViewDesktopBounds,
): Pick<OsViewDesktopIcon, "x" | "y"> | null {
  const { rows, columns } = desktopGridSize(bounds);
  for (let column = 0; column < columns; column += 1) {
    for (let row = 0; row < rows; row += 1) {
      const candidate = {
        x: DEFAULT_DESKTOP_GRID.startX + column * DEFAULT_DESKTOP_GRID.columnWidth,
        y: DEFAULT_DESKTOP_GRID.startY + row * DEFAULT_DESKTOP_GRID.rowHeight,
      };
      if (!icons.some((icon) => desktopSlotsCollide(icon, candidate))) return candidate;
    }
  }
  return null;
}

function desktopGridSize(bounds: OsViewDesktopBounds): { rows: number; columns: number } {
  return {
    rows: Math.max(0, Math.floor(
      (bounds.height - DEFAULT_DESKTOP_GRID.startY - OS_VIEW_DESKTOP_GRID.iconHeight) / DEFAULT_DESKTOP_GRID.rowHeight,
    ) + 1),
    columns: Math.max(0, Math.floor(
      (bounds.width - DEFAULT_DESKTOP_GRID.startX - OS_VIEW_DESKTOP_GRID.iconWidth) / DEFAULT_DESKTOP_GRID.columnWidth,
    ) + 1),
  };
}

function desktopSlot(column: number, row: number): Pick<OsViewDesktopIcon, "x" | "y"> {
  return {
    x: DEFAULT_DESKTOP_GRID.startX + column * DEFAULT_DESKTOP_GRID.columnWidth,
    y: DEFAULT_DESKTOP_GRID.startY + row * DEFAULT_DESKTOP_GRID.rowHeight,
  };
}

/** The free grid slot nearest to where an icon was dropped, or null when none is free. */
export function snapOsViewDesktopIcon(
  icons: readonly OsViewDesktopIcon[],
  path: string,
  point: Pick<OsViewDesktopIcon, "x" | "y">,
  bounds: OsViewDesktopBounds,
): Pick<OsViewDesktopIcon, "x" | "y"> | null {
  const others = icons.filter((icon) => icon.path !== path);
  const { rows, columns } = desktopGridSize(bounds);
  let best: Pick<OsViewDesktopIcon, "x" | "y"> | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let column = 0; column < columns; column += 1) {
    for (let row = 0; row < rows; row += 1) {
      const slot = desktopSlot(column, row);
      const distance = (slot.x - point.x) ** 2 + (slot.y - point.y) ** 2;
      if (distance >= bestDistance || others.some((icon) => desktopSlotsCollide(icon, slot))) continue;
      best = slot;
      bestDistance = distance;
    }
  }
  return best;
}

// Overflow stays within this many columns past the screen, so saved coordinates stay in range.
const MAX_TIDY_OVERFLOW_COLUMNS = 100;

/**
 * Every icon lined up on the grid from the left. Icons stay in the order of
 * their nearest columns, empty columns close up, and each packs to its top; a full column spills to the first free slot, then to columns
 * past the right edge, so none is lost on a small screen.
 */
export function tidyOsViewDesktopIcons(
  icons: readonly OsViewDesktopIcon[],
  bounds: OsViewDesktopBounds,
): OsViewDesktopIcon[] {
  const { rows, columns } = desktopGridSize(bounds);
  const overflowRows = Math.max(1, rows, Math.ceil(icons.length / MAX_TIDY_OVERFLOW_COLUMNS));
  const columnOf = (icon: OsViewDesktopIcon) =>
    Math.max(0, Math.round((icon.x - DEFAULT_DESKTOP_GRID.startX) / DEFAULT_DESKTOP_GRID.columnWidth));
  const ordered = [...icons].sort((left, right) => columnOf(left) - columnOf(right)
    || left.y - right.y || left.x - right.x || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  // Bounded by the icons passed in (at most OS_VIEW_DESKTOP_GRID.maxIcons).
  const usedColumns = [...new Set(ordered.map(columnOf))];
  const taken = new Set<string>();
  const firstFree = (from: number, to: number, height: number): string | null => {
    for (let column = from; column < to; column += 1) {
      for (let row = 0; row < height; row += 1) {
        const key = `${column},${row}`;
        if (!taken.has(key)) return key;
      }
    }
    return null;
  };
  return ordered.map((icon) => {
    // Empty columns close up, so the columns line up from the left in their order.
    const column = usedColumns.indexOf(columnOf(icon));
    const key = (column < columns ? firstFree(column, column + 1, rows) : null)
      ?? firstFree(0, columns, rows)
      ?? firstFree(columns, columns + icons.length, overflowRows)!;
    taken.add(key);
    const [slotColumn, slotRow] = key.split(",").map(Number) as [number, number];
    return { ...icon, ...desktopSlot(slotColumn, slotRow) };
  });
}

/**
 * Every saved icon after tidying the ones on screen, from where they are drawn
 * now. An icon whose app is missing is not drawn, so it keeps its place and
 * never takes a slot from a visible one. The saved order does not change.
 */
export function tidyShownOsViewDesktopIcons(
  icons: readonly OsViewDesktopIcon[],
  shownPaths: ReadonlySet<string>,
  bounds: OsViewDesktopBounds,
): OsViewDesktopIcon[] {
  const shown = fitOsViewDesktopIconsToViewport(icons.filter((icon) => shownPaths.has(icon.path)), bounds);
  // Bounded by the icons passed in (at most OS_VIEW_DESKTOP_GRID.maxIcons).
  const tidied = new Map(tidyOsViewDesktopIcons(shown, bounds).map((icon) => [icon.path, icon]));
  return icons.map((icon) => ({ ...(tidied.get(icon.path) ?? icon) }));
}

/** Undoes a tidy for the icons still where it put them; later moves and additions stay. */
export function restoreTidiedOsViewDesktopIcons(
  current: readonly OsViewDesktopIcon[],
  previous: readonly OsViewDesktopIcon[],
  tidied: readonly OsViewDesktopIcon[],
): OsViewDesktopIcon[] {
  return current.map((icon) => {
    const put = tidied.find((candidate) => candidate.path === icon.path);
    const before = previous.find((candidate) => candidate.path === icon.path);
    return put && before && put.x === icon.x && put.y === icon.y ? { ...before } : { ...icon };
  });
}

/** Derive render-only safe positions; callers must keep the canonical coordinates unchanged. */
export function fitOsViewDesktopIconsToViewport(
  icons: readonly OsViewDesktopIcon[],
  bounds: OsViewDesktopBounds,
): OsViewDesktopIcon[] {
  const placed: OsViewDesktopIcon[] = [];
  for (const icon of icons) {
    if (validDesktopSlot(icon.x, icon.y, bounds)
      && !placed.some((candidate) => desktopSlotsCollide(candidate, icon))) {
      placed.push({ ...icon });
      continue;
    }
    const slot = findOpenOsViewDesktopSlot(placed, bounds);
    if (slot) {
      placed.push({ ...icon, ...slot });
      continue;
    }
    // When the viewport is too small for every icon, keep the full catalog
    // reachable in overflow columns. Renderers expose this overflow by
    // scrolling; canonical coordinates remain untouched.
    const firstOverflowColumn = Math.max(0, Math.ceil(
      (bounds.width - DEFAULT_DESKTOP_GRID.startX) / DEFAULT_DESKTOP_GRID.columnWidth,
    ));
    const displayY = Math.max(0, Math.min(
      DEFAULT_DESKTOP_GRID.startY,
      bounds.height - OS_VIEW_DESKTOP_GRID.iconHeight,
    ));
    const firstOverflowX = DEFAULT_DESKTOP_GRID.startX
      + firstOverflowColumn * DEFAULT_DESKTOP_GRID.columnWidth;
    const furthestPlacedX = placed.reduce(
      (furthest, existing) => Math.max(furthest, existing.x),
      firstOverflowX - DEFAULT_DESKTOP_GRID.columnWidth,
    );
    placed.push({
      ...icon,
      x: Math.max(firstOverflowX, furthestPlacedX + DEFAULT_DESKTOP_GRID.columnWidth),
      y: displayY,
    });
  }
  return placed;
}

export function normalizeOsViewMode(value: unknown): OsViewMode {
  return (OS_VIEW_MODES as readonly unknown[]).includes(value) ? (value as OsViewMode) : "desktop";
}

/** The Desktop/Canvas toggle. From the blackboard it leads to Desktop. */
export function otherOsViewMode(mode: OsViewMode): OsViewMode {
  return mode === "desktop" ? "canvas" : "desktop";
}

export function isOsViewDestinationPath(path: string): boolean {
  return Object.values(OS_VIEW_DESTINATION_PATHS).includes(path);
}

const OsViewPathSchema = z.string().min(1).max(2048);
const OsViewCoordinateSchema = z.number().finite().min(-16_384).max(16_384);
const OsViewDimensionSchema = z.number().finite().min(1).max(16_384);
const OsViewTerminalLayoutIdSchema = z.string().regex(/^term-layout_[0-9a-f]{32}$/);

export const OsViewAppStateSchema = z.object({
  path: OsViewPathSchema,
  title: z.string().min(1).max(256),
  iconKey: z.string().min(1).max(256).optional(),
  state: z.enum(["open", "minimized", "closed"]),
}).strict();

export const OsViewWindowGeometrySchema = z.object({
  path: OsViewPathSchema,
  x: OsViewCoordinateSchema,
  y: OsViewCoordinateSchema,
  width: OsViewDimensionSchema,
  height: OsViewDimensionSchema,
  terminalLayoutId: OsViewTerminalLayoutIdSchema.optional(),
}).strict();

export const OsViewDesktopIconSchema = z.object({
  path: OsViewPathSchema,
  iconKey: z.string().min(1).max(256).optional(),
  x: OsViewCoordinateSchema,
  y: OsViewCoordinateSchema,
}).strict();

export const LegacyDesktopImportSchema = z.object({
  pinnedApps: z.array(OsViewPathSchema).max(512).optional(),
  desktopIcons: z.array(OsViewDesktopIconSchema).max(512).optional(),
}).strict();

export const OsViewCanvasTransformSchema = z.object({
  panX: OsViewCoordinateSchema,
  panY: OsViewCoordinateSchema,
  zoom: z.number().finite().min(0.1).max(4),
}).strict();

export const OsViewDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  apps: z.array(OsViewAppStateSchema).max(512),
  pinnedApps: z.array(OsViewPathSchema).max(512),
  desktop: z.object({
    windows: z.array(OsViewWindowGeometrySchema).max(512),
    icons: z.array(OsViewDesktopIconSchema).max(512),
  }).strict(),
  canvas: z.object({
    windows: z.array(OsViewWindowGeometrySchema).max(512),
    transform: OsViewCanvasTransformSchema,
  }).strict(),
}).strict();

export const OsViewStatePatchSchema = z.object({
  apps: z.array(OsViewAppStateSchema).max(512).optional(),
  pinnedApps: z.array(OsViewPathSchema).max(512).optional(),
  desktop: z.object({
    windows: z.array(OsViewWindowGeometrySchema).max(512).optional(),
    icons: z.array(OsViewDesktopIconSchema).max(512).optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, "Desktop patch cannot be empty").optional(),
  canvas: z.object({
    windows: z.array(OsViewWindowGeometrySchema).max(512).optional(),
    transform: OsViewCanvasTransformSchema.optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, "Canvas patch cannot be empty").optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Patch cannot be empty");

export const OsViewMutationIdSchema = z.string().regex(/^osvm_[a-f0-9]{32}$/);

export const PatchOsViewStateRequestSchema = z.object({
  baseRevision: z.number().int().min(1),
  mutationId: OsViewMutationIdSchema,
  patch: OsViewStatePatchSchema,
}).strict();

export const OsViewStateResponseSchema = z.object({
  revision: z.number().int().min(1),
  document: OsViewDocumentSchema,
  updatedAt: z.string().datetime(),
}).strict();

export type OsViewAppState = z.infer<typeof OsViewAppStateSchema>;
export type OsViewWindowGeometry = z.infer<typeof OsViewWindowGeometrySchema>;
export type OsViewDesktopIcon = z.infer<typeof OsViewDesktopIconSchema>;
export type LegacyDesktopImport = z.infer<typeof LegacyDesktopImportSchema>;
export type OsViewCanvasTransform = z.infer<typeof OsViewCanvasTransformSchema>;
export type OsViewDocument = z.infer<typeof OsViewDocumentSchema>;
export type OsViewStatePatch = z.infer<typeof OsViewStatePatchSchema>;
export type PatchOsViewStateRequest = z.infer<typeof PatchOsViewStateRequestSchema>;
export type OsViewStateResponse = z.infer<typeof OsViewStateResponseSchema>;

export function legacyDesktopImportFromConfig(value: unknown): LegacyDesktopImport | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const config = value as Record<string, unknown>;
  const candidate = Object.prototype.hasOwnProperty.call(config, "legacyDesktopImport")
    ? config.legacyDesktopImport
    : {
        ...(Object.prototype.hasOwnProperty.call(config, "pinnedApps")
          ? { pinnedApps: config.pinnedApps }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(config, "desktopIcons")
          ? { desktopIcons: config.desktopIcons }
          : {}),
      };
  const parsed = LegacyDesktopImportSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function normalizeOsViewDesktopIcons(
  icons: readonly OsViewDesktopIcon[],
): OsViewDesktopIcon[] {
  const normalized: OsViewDesktopIcon[] = [];
  const seen = new Set<string>();
  for (const icon of icons) {
    const path = normalizeOsViewDesktopAppPath(icon.path);
    if (seen.has(path)) continue;
    seen.add(path);
    normalized.push({ ...icon, path });
  }
  return normalized;
}

export function createDefaultOsViewDesktopIcons(): OsViewDesktopIcon[] {
  return DEFAULT_OS_VIEW_DESKTOP_APP_PATHS.map((path, index) => ({
    path,
    x: DEFAULT_DESKTOP_GRID.startX + (index % DEFAULT_DESKTOP_GRID.columns) * DEFAULT_DESKTOP_GRID.columnWidth,
    y: DEFAULT_DESKTOP_GRID.startY + Math.floor(index / DEFAULT_DESKTOP_GRID.columns) * DEFAULT_DESKTOP_GRID.rowHeight,
  }));
}

export function createDefaultOsViewDocument(): OsViewDocument {
  return {
    schemaVersion: 1,
    apps: [],
    pinnedApps: [],
    desktop: { windows: [], icons: createDefaultOsViewDesktopIcons() },
    canvas: {
      windows: [],
      transform: { panX: 0, panY: 0, zoom: 1 },
    },
  };
}

export function mergeOsViewStatePatch(
  document: OsViewDocument,
  patch: OsViewStatePatch,
): OsViewDocument {
  return OsViewDocumentSchema.parse({
    ...document,
    ...patch,
    desktop: patch.desktop ? { ...document.desktop, ...patch.desktop } : document.desktop,
    canvas: patch.canvas ? { ...document.canvas, ...patch.canvas } : document.canvas,
  });
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function rebaseRecord<T extends Record<string, unknown>>(
  base: T,
  latest: T,
  desired: T,
): T {
  const rebased: Record<string, unknown> = { ...latest };
  for (const key of new Set([...Object.keys(base), ...Object.keys(desired)])) {
    if (jsonEqual(base[key], desired[key])) continue;
    if (key in desired) rebased[key] = desired[key];
    else delete rebased[key];
  }
  return rebased as T;
}

function rebasePathCollection<T extends { path: string }>(
  base: readonly T[],
  latest: readonly T[],
  desired: readonly T[],
): T[] {
  const baseByPath = new Map(base.map((entry) => [entry.path, entry]));
  const desiredByPath = new Map(desired.map((entry) => [entry.path, entry]));
  const removedPaths = new Set(
    base.filter((entry) => !desiredByPath.has(entry.path)).map((entry) => entry.path),
  );
  const rebased = latest.filter((entry) => !removedPaths.has(entry.path)).map((entry) => ({ ...entry }));
  const indexByPath = new Map(rebased.map((entry, index) => [entry.path, index]));

  for (const desiredEntry of desired) {
    const baseEntry = baseByPath.get(desiredEntry.path);
    const latestIndex = indexByPath.get(desiredEntry.path);
    const latestEntry = latestIndex === undefined ? undefined : rebased[latestIndex];
    if (baseEntry && jsonEqual(baseEntry, desiredEntry)) continue;

    const nextEntry = baseEntry && latestEntry
      ? rebaseRecord(
        baseEntry as unknown as Record<string, unknown>,
        latestEntry as unknown as Record<string, unknown>,
        desiredEntry as unknown as Record<string, unknown>,
      ) as T
      : { ...desiredEntry };
    if (latestIndex === undefined) {
      indexByPath.set(nextEntry.path, rebased.length);
      rebased.push(nextEntry);
    } else {
      rebased[latestIndex] = nextEntry;
    }
  }

  return rebased;
}

function rebaseStringCollection(
  base: readonly string[],
  latest: readonly string[],
  desired: readonly string[],
): string[] {
  const baseSet = new Set(base);
  const desiredSet = new Set(desired);
  const removed = new Set(base.filter((value) => !desiredSet.has(value)));
  const rebased = latest.filter((value) => !removed.has(value));
  for (const value of desired) {
    if (!baseSet.has(value) && !rebased.includes(value)) rebased.push(value);
  }
  return rebased;
}

/**
 * Reapplies a stale snapshot patch over the latest aggregate after an
 * optimistic-concurrency conflict. Collections merge by canonical path and
 * changed fields, so unrelated edits from another client survive the retry.
 */
export function rebaseOsViewStatePatch(
  base: OsViewDocument,
  latest: OsViewDocument,
  patch: OsViewStatePatch,
): OsViewStatePatch {
  return OsViewStatePatchSchema.parse({
    ...(patch.apps ? {
      apps: rebasePathCollection(base.apps, latest.apps, patch.apps),
    } : {}),
    ...(patch.pinnedApps ? {
      pinnedApps: rebaseStringCollection(base.pinnedApps, latest.pinnedApps, patch.pinnedApps),
    } : {}),
    ...(patch.desktop ? {
      desktop: {
        ...(patch.desktop.windows ? {
          windows: rebasePathCollection(
            base.desktop.windows,
            latest.desktop.windows,
            patch.desktop.windows,
          ),
        } : {}),
        ...(patch.desktop.icons ? {
          icons: rebasePathCollection(
            base.desktop.icons,
            latest.desktop.icons,
            patch.desktop.icons,
          ),
        } : {}),
      },
    } : {}),
    ...(patch.canvas ? {
      canvas: {
        ...(patch.canvas.windows ? {
          windows: rebasePathCollection(
            base.canvas.windows,
            latest.canvas.windows,
            patch.canvas.windows,
          ),
        } : {}),
        ...(patch.canvas.transform ? {
          transform: rebaseRecord(
            base.canvas.transform,
            latest.canvas.transform,
            patch.canvas.transform,
          ),
        } : {}),
      },
    } : {}),
  });
}
