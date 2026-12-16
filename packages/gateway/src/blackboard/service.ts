/**
 * The blackboard service: the repository plus what happens after a commit.
 * After every successful write it notifies `/ws/blackboard` subscribers with
 * the new revision, then asks the home mirror to sync. Neither can undo the
 * commit: a failed broadcast or mirror write is logged, and the mirror retries.
 */
import type { JsonPatchOp, SpacePatch } from "@matrix-os/contracts/blackboard";
import type { BlackboardMirror } from "./mirror.js";
import { BlackboardValidationError, type BlackboardRepository } from "./repository.js";
import { checkSpaceTheme } from "./space-theme.js";
import type { BlackboardSubscriptionHub } from "./subscriptions.js";
import type { BlockCatalog } from "./validate.js";

interface ServiceLog {
  warn(message: string, detail?: Record<string, string>): void;
}

export interface BlockSummary {
  type: string;
  version: number;
  category: string;
  summary: string;
  binds: Record<string, unknown>;
  events: string[];
  children: { min: number; max: number; types?: string[] } | null;
  size: { minSpan: number; idealSpan: number; minHeight: number };
  use: string[];
  avoid: string[];
  empty: string;
}

export class BlackboardService {
  readonly repository: BlackboardRepository;
  private readonly catalog: BlockCatalog;
  private readonly hub: BlackboardSubscriptionHub;
  private readonly mirror: BlackboardMirror | null;
  private readonly mirrorOwnerId: string | null;
  private readonly log: ServiceLog;
  /** Told after a view's saved revision changes (live sources restart from it). Set once at startup. */
  onViewSaved: ((ownerId: string, viewId: string) => void) | null = null;

  /** `mirrorOwnerId` is the machine owner: only their space is mirrored to home/shell. */
  constructor(options: { repository: BlackboardRepository; catalog: BlockCatalog; hub: BlackboardSubscriptionHub; mirror?: BlackboardMirror | null; mirrorOwnerId?: string | null; log: ServiceLog }) {
    this.mirrorOwnerId = options.mirrorOwnerId ?? null;
    this.repository = options.repository;
    this.catalog = options.catalog;
    this.hub = options.hub;
    this.mirror = options.mirror ?? null;
    this.log = options.log;
  }

  getSpace(ownerId: string) {
    return this.repository.getOrCreateSpace(ownerId);
  }

  /** The owner's own edit. A theme that fails contrast is kept only with the owner's override, and then with a warning. */
  async patchSpace(ownerId: string, input: { baseRevision: number; mutationId: string; patch: SpacePatch }) {
    const check = input.patch.theme ? checkSpaceTheme(input.patch.theme) : { ok: true as const, warning: null };
    if (!check.ok) throw new BlackboardValidationError(check.issues);
    const result = await this.repository.patchSpace(ownerId, input);
    this.after(ownerId, () => this.hub.broadcastOwner(ownerId, { type: "space.patched", revision: result.revision, updatedAt: result.updatedAt }));
    return check.warning ? { ...result, warning: check.warning } : result;
  }

  listViews(ownerId: string, options: { kind?: string; limit?: number }) {
    return this.repository.listViews(ownerId, options);
  }

  getView(ownerId: string, id: string) {
    return this.repository.getView(ownerId, id);
  }

  async createView(ownerId: string, input: { kind: string; name: string; spec: Record<string, unknown>; author: "owner" | "kernel" }) {
    const result = await this.repository.createView(ownerId, { kind: input.kind, name: input.name, spec: input.spec, createdBy: input.author });
    this.after(ownerId, () => this.hub.broadcastOwner(ownerId, { type: "view.created", viewId: result.id, revision: result.revision }));
    return result;
  }

  async patchView(ownerId: string, id: string, input: { baseRevision: number; mutationId: string; ops: JsonPatchOp[]; summary: string; author: "owner" | "kernel" }) {
    const result = await this.repository.patchView(ownerId, id, input);
    this.after(ownerId, () => this.hub.broadcastView(ownerId, id, { type: "view.patched", viewId: id, revision: result.revision, ops: input.ops, author: input.author }));
    this.saved(ownerId, id);
    return result;
  }

  async deleteView(ownerId: string, id: string, input: { baseRevision: number }) {
    await this.repository.deleteView(ownerId, id, input);
    this.after(ownerId, () => this.hub.broadcastOwner(ownerId, { type: "view.deleted", viewId: id }));
  }

  listVersions(ownerId: string, id: string, options: { limit: number; before?: number }) {
    return this.repository.listVersions(ownerId, id, options);
  }

  async restoreView(ownerId: string, id: string, input: { revision: number; mutationId: string }) {
    const result = await this.repository.restoreView(ownerId, id, input);
    this.after(ownerId, () => this.hub.broadcastView(ownerId, id, { type: "view.patched", viewId: id, revision: result.revision, author: "owner", restored: input.revision }));
    this.saved(ownerId, id);
    return result;
  }

  async forkView(ownerId: string, id: string, input: { name: string }) {
    const result = await this.repository.forkView(ownerId, id, input);
    this.after(ownerId, () => this.hub.broadcastOwner(ownerId, { type: "view.created", viewId: result.id, revision: result.revision }));
    return result;
  }

  /** After a compose turn's commit transaction: notify subscribers, then mirror. */
  committed(ownerId: string, change: { viewId: string; revision: number | null; created: boolean; ops: JsonPatchOp[]; spaceRevision: number | null }): void {
    this.after(ownerId, () => {
      if (change.revision !== null) {
        if (change.created) this.hub.broadcastOwner(ownerId, { type: "view.created", viewId: change.viewId, revision: change.revision });
        else this.hub.broadcastView(ownerId, change.viewId, { type: "view.patched", viewId: change.viewId, revision: change.revision, ops: change.ops, author: "kernel" });
      }
      if (change.spaceRevision !== null) this.hub.broadcastOwner(ownerId, { type: "space.patched", revision: change.spaceRevision });
    });
    if (change.revision !== null && !change.created) this.saved(ownerId, change.viewId);
  }

  /** After a change across several views (`view-batch.ts`): one notice per view, then one mirror sync. */
  viewsChanged(ownerId: string, changes: ReadonlyArray<{ viewId: string; revision: number; ops: JsonPatchOp[] }>, author: "owner" | "kernel" = "owner"): void {
    if (changes.length === 0) return;
    this.after(ownerId, () => {
      for (const change of changes) {
        this.hub.broadcastView(ownerId, change.viewId, { type: "view.patched", viewId: change.viewId, revision: change.revision, ops: change.ops, author });
      }
    });
  }

  /** Manifests as the kernel and shell read them: no schemas, no examples, no code. */
  blocks(): BlockSummary[] {
    return [...this.catalog.types].sort().flatMap((type) => {
      const manifest = this.catalog.manifest(type);
      if (!manifest) return [];
      return [{
        type: manifest.type,
        version: manifest.version,
        category: manifest.category,
        summary: manifest.summary,
        binds: manifest.binds,
        events: Object.keys(manifest.events),
        children: manifest.children ?? null,
        size: manifest.size,
        use: manifest.use,
        avoid: manifest.avoid,
        empty: manifest.empty,
      }];
    });
  }

  private saved(ownerId: string, viewId: string): void {
    try {
      this.onViewSaved?.(ownerId, viewId);
    } catch (error) {
      this.log.warn("[blackboard] view saved hook failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }

  private after(ownerId: string, notify: () => void): void {
    try {
      notify();
    } catch (error) {
      this.log.warn("[blackboard] realtime notify failed", { error: error instanceof Error ? error.name : "unknown" });
    }
    if (!this.mirror || ownerId !== this.mirrorOwnerId) return;
    this.mirror.sync(ownerId).then(
      (ok) => {
        if (!ok) this.log.warn("[blackboard] home mirror is behind; it will retry");
      },
      (error: unknown) => this.log.warn("[blackboard] home mirror sync threw", { error: error instanceof Error ? error.name : "unknown" }),
    );
  }
}
