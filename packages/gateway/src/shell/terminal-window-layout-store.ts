import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { TerminalRefSchema, type TerminalRef } from "@matrix-os/contracts";
import { CanonicalLayoutDeletions, canonicalLayoutKey, type CanonicalInventory } from "./canonical-layout-deletions.js";
import { z } from "zod/v4";
import { writeUtf8FileAtomic } from "./atomic-write.js";
import { SESSION_NAME_PATTERN } from "./names.js";

export const TerminalWindowLayoutIdSchema = z.string().regex(/^term-layout_[0-9a-f]{32}$/);
const SessionNameSchema = z.string().regex(SESSION_NAME_PATTERN);
const BOUNDED_ID = z.string().min(1).max(128);
const MAX_LAYOUTS = 64;
const MAX_TABS = 32;
const MAX_PANES = 64;
const MAX_TREE_DEPTH = 10;
const MAX_TOMBSTONES = 256;
const MAX_SESSION_LIFECYCLE_LOCKS = 256;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

const PaneSchema = z.object({
  type: z.literal("pane"),
  id: BOUNDED_ID,
  cwd: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(128).optional(),
  claudeMode: z.boolean().optional(),
  startupCommand: z.string().min(1).max(4096).optional(),
  compatMode: z.literal("codex-tui").optional(),
}).strict();

type TerminalPaneNode = z.infer<typeof PaneSchema> | {
  type: "split";
  direction: "horizontal" | "vertical";
  children: [TerminalPaneNode, TerminalPaneNode];
  ratio: number;
};

const PaneNodeSchema: z.ZodType<TerminalPaneNode> = z.lazy(() => z.union([
  PaneSchema,
  z.object({
    type: z.literal("split"),
    direction: z.enum(["horizontal", "vertical"]),
    children: z.tuple([PaneNodeSchema, PaneNodeSchema]),
    ratio: z.number().min(0.05).max(0.95),
  }).strict(),
]));

const TerminalTabSchema = z.object({
  id: BOUNDED_ID,
  label: z.string().max(128),
  paneTree: PaneNodeSchema,
}).strict();

function paneTreeWithinLimits(node: TerminalPaneNode, depth = 0): { panes: number; valid: boolean } {
  if (depth > MAX_TREE_DEPTH) return { panes: 0, valid: false };
  if (node.type === "pane") return { panes: 1, valid: true };
  const left = paneTreeWithinLimits(node.children[0], depth + 1);
  const right = paneTreeWithinLimits(node.children[1], depth + 1);
  return {
    panes: left.panes + right.panes,
    valid: left.valid && right.valid && left.panes + right.panes <= MAX_PANES,
  };
}

export const TerminalWindowLayoutSchema = z.object({
  tabs: z.array(TerminalTabSchema).max(MAX_TABS),
  activeTabId: BOUNDED_ID.or(z.literal("")),
  sidebarOpen: z.boolean().optional(),
}).strict().superRefine((layout, ctx) => {
  const paneCount = layout.tabs.reduce((count, tab) => {
    const result = paneTreeWithinLimits(tab.paneTree);
    if (!result.valid) {
      ctx.addIssue({ code: "custom", message: "Pane tree exceeds limits" });
    }
    return count + result.panes;
  }, 0);
  if (paneCount > MAX_PANES) {
    ctx.addIssue({ code: "custom", message: "Layout has too many panes" });
  }
});

export type TerminalWindowLayout = z.infer<typeof TerminalWindowLayoutSchema>;

const PersistedLayoutSchema = z.object({
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
  layout: TerminalWindowLayoutSchema,
}).strict();

const TombstoneSchema = z.object({
  sessionName: SessionNameSchema,
  deletedAt: z.iso.datetime(),
  state: z.enum(["pending", "complete"]).default("complete"),
}).strict();

const StateSchema = z.object({
  version: z.literal(1),
  layouts: z.record(TerminalWindowLayoutIdSchema, PersistedLayoutSchema),
  tombstones: z.array(TombstoneSchema).max(MAX_TOMBSTONES),
}).strict();

type TerminalLayoutState = z.infer<typeof StateSchema>;

function emptyState(): TerminalLayoutState {
  return { version: 1, layouts: {}, tombstones: [] };
}

function emptyLayout(): TerminalWindowLayout {
  return { tabs: [], activeTabId: "", sidebarOpen: true };
}

function isErrnoCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === code;
}

function removeSessionFromPaneTree(node: TerminalPaneNode, names: ReadonlySet<string>): TerminalPaneNode | null {
  if (node.type === "pane") {
    return node.sessionId && names.has(node.sessionId) ? null : node;
  }
  const left = removeSessionFromPaneTree(node.children[0], names);
  const right = removeSessionFromPaneTree(node.children[1], names);
  if (!left) return right;
  if (!right) return left;
  if (left === node.children[0] && right === node.children[1]) return node;
  return { ...node, children: [left, right] };
}

function removeSessionFromLayout(layout: TerminalWindowLayout, names: ReadonlySet<string>): TerminalWindowLayout {
  if (!names.size) return layout;
  let changed = false;
  const tabs = layout.tabs.flatMap((tab) => {
    const paneTree = removeSessionFromPaneTree(tab.paneTree, names);
    if (paneTree === tab.paneTree) return [tab];
    changed = true;
    return paneTree ? [{ ...tab, paneTree }] : [];
  });
  if (!changed) return layout;
  return {
    ...layout,
    tabs,
    activeTabId: tabs.some((tab) => tab.id === layout.activeTabId)
      ? layout.activeTabId
      : tabs[0]?.id ?? "",
  };
}

export class TerminalLayoutRevisionConflictError extends Error {
  constructor() {
    super("Terminal layout revision conflict");
    this.name = "TerminalLayoutRevisionConflictError";
  }
}

export class TerminalWindowLayoutStore {
  private readonly statePath: string;
  private readonly legacyLayoutPath: string;
  private readonly now: () => Date;
  private readonly canonical?: CanonicalLayoutDeletions;
  private mutationTail: Promise<void> = Promise.resolve();
  private readonly sessionLifecycleTails = new Map<string, Promise<void>>();

  constructor(options: { homePath: string; now?: () => Date; listCanonicalWorkspaces?: CanonicalInventory }) {
    this.statePath = join(resolve(options.homePath), "system", "terminal-window-layouts.json");
    this.legacyLayoutPath = join(resolve(options.homePath), "system", "terminal-layout.json");
    this.now = options.now ?? (() => new Date());
    if (options.listCanonicalWorkspaces) this.canonical = new CanonicalLayoutDeletions(options.homePath, this.now, options.listCanonicalWorkspaces);
  }

  async get(layoutId: string): Promise<{ layoutId: string; revision: number; layout: TerminalWindowLayout }> {
    const safeLayoutId = TerminalWindowLayoutIdSchema.parse(layoutId);
    return this.withMutationLock(async () => {
      const state = await this.read(safeLayoutId);
      const pruned = this.pruneTombstones(state);
      const entry = pruned.state.layouts[safeLayoutId];
      const absent = entry ? await this.canonicalAbsences(entry.layout, "read") : new Set<string>();
      const changed = entry && this.pruneEntry(entry, absent);
      if (pruned.changed || changed) await this.write(pruned.state);
      console.info("[terminal-layout]", {
        event: "terminal.layout.read",
        layoutId: safeLayoutId,
        revision: entry?.revision ?? 0,
      });
      return {
        layoutId: safeLayoutId,
        revision: entry?.revision ?? 0,
        layout: entry?.layout ?? emptyLayout(),
      };
    });
  }

  async put(
    layoutId: string,
    baseRevision: number,
    input: unknown,
  ): Promise<{ layoutId: string; revision: number; layout: TerminalWindowLayout }> {
    const safeLayoutId = TerminalWindowLayoutIdSchema.parse(layoutId);
    const safeBaseRevision = z.number().int().nonnegative().parse(baseRevision);
    const parsedLayout = TerminalWindowLayoutSchema.parse(input);
    return this.withMutationLock(async () => {
      const pruned = this.pruneTombstones(await this.read());
      const state = pruned.state;
      const currentRevision = state.layouts[safeLayoutId]?.revision ?? 0;
      if (currentRevision !== safeBaseRevision) {
        console.info("[terminal-layout]", {
          event: "terminal.layout.conflict",
          layoutId: safeLayoutId,
          revision: currentRevision,
        });
        throw new TerminalLayoutRevisionConflictError();
      }
      const tombstonedNames = await this.canonicalAbsences(parsedLayout, "save");
      for (const entry of state.tombstones) tombstonedNames.add(entry.sessionName);
      const layout = removeSessionFromLayout(parsedLayout, tombstonedNames);
      if (!state.layouts[safeLayoutId] && Object.keys(state.layouts).length >= MAX_LAYOUTS) {
        const oldest = Object.entries(state.layouts)
          .sort((left, right) => left[1].updatedAt.localeCompare(right[1].updatedAt))[0]?.[0];
        if (oldest) delete state.layouts[oldest];
      }
      const revision = currentRevision + 1;
      state.layouts[safeLayoutId] = {
        revision,
        updatedAt: this.now().toISOString(),
        layout,
      };
      await this.write(state);
      console.info("[terminal-layout]", {
        event: "terminal.layout.write",
        layoutId: safeLayoutId,
        revision,
      });
      return { layoutId: safeLayoutId, revision, layout };
    });
  }

  async deleteLayout(layoutId: string): Promise<void> {
    const safeLayoutId = TerminalWindowLayoutIdSchema.parse(layoutId);
    return this.withMutationLock(async () => {
      const state = await this.read();
      if (!(safeLayoutId in state.layouts)) return;
      delete state.layouts[safeLayoutId];
      await this.write(state);
    });
  }

  async deleteCanonicalTab(refInput: TerminalRef, end: () => Promise<void>, options?: { requireCurrent: boolean }): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    const canonical = this.canonical;
    if (!canonical) throw new Error("Canonical terminal inventory unavailable");
    const key = canonicalLayoutKey(ref);
    const names = new Set([key]);
    await this.withLifecycleLock(key, async () => {
      const completed = !options?.requireCurrent && await this.withMutationLock(() => canonical.absent(names, "save"));
      if (!completed || !completed.has(key)) await end();
      await this.withMutationLock(async () => {
        await canonical.remember(ref);
        // A caller can create a replacement with this same public ref while End is returning.
        if (!(await canonical.absent(names, "save")).has(key)) return;
        const state = await this.read();
        let changed = false;
        for (const entry of Object.values(state.layouts)) {
          if (this.pruneEntry(entry, names)) changed = true;
        }
        if (changed) await this.write(state);
      });
    });
  }

  private async canonicalAbsences(layout: TerminalWindowLayout, operation: "read" | "save"): Promise<Set<string>> {
    if (!this.canonical) return new Set();
    const names = new Set<string>();
    const visit = (node: TerminalPaneNode) => {
      if (node.type === "split") { node.children.forEach(visit); return; }
      if (node.sessionId?.startsWith("tws_")) names.add(node.sessionId);
    };
    for (const tab of layout.tabs) visit(tab.paneTree);
    return names.size ? this.canonical.absent(names, operation) : new Set();
  }

  private pruneEntry(entry: z.infer<typeof PersistedLayoutSchema>, names: ReadonlySet<string>): boolean {
    if (!names.size) return false;
    const layout = removeSessionFromLayout(entry.layout, names);
    if (layout === entry.layout) return false;
    entry.layout = layout;
    entry.revision += 1;
    entry.updatedAt = this.now().toISOString();
    return true;
  }

  async deleteSessionReferences(sessionName: string): Promise<void> {
    await this.persistSessionDeletion(sessionName, "complete");
  }

  async beginSessionDeletion(sessionName: string): Promise<void> {
    await this.persistSessionDeletion(sessionName, "pending");
  }

  async completeSessionDeletion(sessionName: string): Promise<void> {
    const safeSessionName = SessionNameSchema.parse(sessionName);
    return this.withMutationLock(async () => {
      const state = this.pruneTombstones(await this.read()).state;
      const existingIndex = state.tombstones.findIndex((entry) => entry.sessionName === safeSessionName);
      if (existingIndex < 0) {
        throw new Error("Terminal deletion intent is missing");
      }
      const existing = state.tombstones[existingIndex]!;
      if (existing.state === "complete") return;
      state.tombstones[existingIndex] = {
        ...existing,
        state: "complete",
        deletedAt: this.now().toISOString(),
      };
      await this.write(state);
      console.info("[terminal-layout]", {
        event: "terminal.session.deletion.completed",
        sessionName: safeSessionName,
      });
    });
  }

  async clearSessionTombstone(sessionName: string): Promise<void> {
    const safeSessionName = SessionNameSchema.parse(sessionName);
    return this.withMutationLock(async () => {
      const state = this.pruneTombstones(await this.read()).state;
      const next = state.tombstones.filter((entry) => entry.sessionName !== safeSessionName);
      if (next.length === state.tombstones.length) return;
      state.tombstones = next;
      await this.write(state);
    });
  }

  async listSessionTombstones(): Promise<string[]> {
    return this.withMutationLock(async () => {
      const pruned = this.pruneTombstones(await this.read());
      if (pruned.changed) await this.write(pruned.state);
      return pruned.state.tombstones.map((entry) => entry.sessionName);
    });
  }

  async listPendingSessionDeletions(): Promise<string[]> {
    return this.withMutationLock(async () => {
      const pruned = this.pruneTombstones(await this.read());
      if (pruned.changed) await this.write(pruned.state);
      return pruned.state.tombstones
        .filter((entry) => entry.state === "pending")
        .map((entry) => entry.sessionName);
    });
  }

  async isSessionTombstoned(sessionName: string): Promise<boolean> {
    const safeSessionName = SessionNameSchema.parse(sessionName);
    return this.withMutationLock(async () => {
      const pruned = this.pruneTombstones(await this.read());
      if (pruned.changed) await this.write(pruned.state);
      return pruned.state.tombstones.some((entry) => entry.sessionName === safeSessionName);
    });
  }

  async withSessionLifecycleLock<T>(sessionName: string, operation: () => Promise<T>): Promise<T> {
    return this.withLifecycleLock(SessionNameSchema.parse(sessionName), operation);
  }

  private async withLifecycleLock<T>(safeSessionName: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionLifecycleTails.get(safeSessionName) ?? Promise.resolve();
    if (
      !this.sessionLifecycleTails.has(safeSessionName)
      && this.sessionLifecycleTails.size >= MAX_SESSION_LIFECYCLE_LOCKS
    ) {
      throw new Error("Terminal session lifecycle capacity exceeded");
    }
    let release!: () => void;
    const tail = new Promise<void>((resolveRelease) => {
      release = resolveRelease;
    });
    this.sessionLifecycleTails.set(safeSessionName, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.sessionLifecycleTails.get(safeSessionName) === tail) {
        this.sessionLifecycleTails.delete(safeSessionName);
      }
    }
  }

  private async withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((resolveRelease) => {
      release = resolveRelease;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async read(migrateLegacyToLayoutId?: string): Promise<TerminalLayoutState> {
    let raw: string;
    try {
      raw = await readFile(this.statePath, "utf8");
    } catch (err: unknown) {
      if (isErrnoCode(err, "ENOENT")) {
        if (!migrateLegacyToLayoutId) return emptyState();
        try {
          const legacy = TerminalWindowLayoutSchema.parse(JSON.parse(
            await readFile(this.legacyLayoutPath, "utf8"),
          ));
          const state = emptyState();
          state.layouts[migrateLegacyToLayoutId] = {
            revision: 1,
            updatedAt: this.now().toISOString(),
            layout: legacy,
          };
          await this.write(state);
          console.info("[terminal-layout]", {
            event: "terminal.layout.migrated",
            layoutId: migrateLegacyToLayoutId,
          });
          return state;
        } catch (legacyErr: unknown) {
          if (isErrnoCode(legacyErr, "ENOENT")) return emptyState();
          console.warn("[terminal-layout] legacy layout migration skipped:", legacyErr instanceof Error ? legacyErr.name : "UnknownError");
          return emptyState();
        }
      }
      throw err;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch (err: unknown) {
      throw new Error("Invalid terminal window layout state", { cause: err });
    }
    const parsed = StateSchema.safeParse(decoded);
    if (!parsed.success) throw new Error("Invalid terminal window layout state");
    return parsed.data;
  }

  private async write(state: TerminalLayoutState): Promise<void> {
    await mkdir(dirname(this.statePath), { recursive: true, mode: 0o700 });
    await writeUtf8FileAtomic(this.statePath, `${JSON.stringify(StateSchema.parse(state), null, 2)}\n`, 0o600);
  }

  private async persistSessionDeletion(
    sessionName: string,
    deletionState: "pending" | "complete",
  ): Promise<void> {
    const safeSessionName = SessionNameSchema.parse(sessionName);
    return this.withMutationLock(async () => {
      const state = this.pruneTombstones(await this.read()).state;
      const existingIndex = state.tombstones.findIndex((entry) => entry.sessionName === safeSessionName);
      if (existingIndex < 0 && state.tombstones.length >= MAX_TOMBSTONES) {
        const completedIndex = state.tombstones.findIndex((entry) => entry.state === "complete");
        if (completedIndex < 0) {
          throw new Error("Terminal deletion intent capacity exceeded");
        }
        state.tombstones.splice(completedIndex, 1);
      }

      const deletedAt = this.now().toISOString();
      const existing = existingIndex >= 0 ? state.tombstones[existingIndex] : undefined;
      const nextTombstone = {
        sessionName: safeSessionName,
        deletedAt: existing?.state === "pending" && deletionState === "pending"
          ? existing.deletedAt
          : deletedAt,
        state: deletionState,
      } as const;
      if (existingIndex >= 0) {
        state.tombstones[existingIndex] = nextTombstone;
      } else {
        state.tombstones.push(nextTombstone);
      }

      const deletedNames = new Set([safeSessionName]);
      let reconciledLayouts = 0;
      for (const [layoutId, entry] of Object.entries(state.layouts)) {
        const layout = removeSessionFromLayout(entry.layout, deletedNames);
        if (layout === entry.layout) continue;
        reconciledLayouts += 1;
        state.layouts[layoutId] = {
          revision: entry.revision + 1,
          updatedAt: deletedAt,
          layout,
        };
      }
      await this.write(state);
      console.info("[terminal-layout]", {
        event: "terminal.layout.reconciled",
        sessionName: safeSessionName,
        deletionState,
        layouts: reconciledLayouts,
      });
    });
  }

  private pruneTombstones(state: TerminalLayoutState): { state: TerminalLayoutState; changed: boolean } {
    const cutoff = this.now().getTime() - TOMBSTONE_TTL_MS;
    const tombstones = state.tombstones.filter((entry) => (
      entry.state === "pending" || Date.parse(entry.deletedAt) >= cutoff
    ));
    return tombstones.length === state.tombstones.length
      ? { state, changed: false }
      : { state: { ...state, tombstones }, changed: true };
  }
}
