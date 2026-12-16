/**
 * The gateway half of trust prompts (spec 2797 → Protected core; Security →
 * Scopes). When a view's action needs a risky scope the owner has not
 * approved for that view, the broker sends `trust.request` to the owner's
 * shells over `/ws/blackboard`; only the host draws the prompt. The answer
 * comes back as a `trust.answer` frame on the owner's own socket, never over
 * HTTP and never from a view, so a block cannot answer it.
 *
 * - Approve records the grant through `ViewPermissions.grant` (scope and
 *   installation must still match the view), then runs the waiting action.
 * - Deny, expiry (10 minutes) and eviction refuse it; the view asks again on
 *   its next try.
 * - Each prompt resolves once: it leaves the registry before any await, and
 *   every shell of the owner gets `trust.resolved`.
 * - A grant prompt asks to give an owner-made block bridge powers beyond
 *   `props`, `theme` and `emit` (spec → Owner-made blocks). Approve runs its
 *   `apply`, which records the grant; the block is drawn again with it.
 * - A publish prompt lists what will be public (spec → Sharing and
 *   publishing). Approve mints a one-time publish token, sent only in the
 *   owner's own `trust.resolved` frame; the publish route requires it.
 * - An import prompt shows a gallery item's risky scopes, apps and block
 *   powers before install. Approve runs its `apply`, which installs it.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod/v4";
import type { AppOsRiskyScope } from "@matrix-os/contracts/app-os";
import { OwnerBlockCapabilitySchema, type OwnerBlockCapability } from "@matrix-os/contracts/blackboard";
import type { ViewPermissions } from "./ops/permissions.js";

export const TRUST_TTL_MS = 10 * 60_000;
const MAX_PENDING = 256;
const MAX_PER_OWNER = 8;

export const TrustIdSchema = z.string().regex(/^tr_[a-f0-9]{16}$/);
export const TrustAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("permission"), decision: z.enum(["approve", "deny"]) }),
  z.strictObject({ kind: z.literal("grant"), decision: z.enum(["approve", "deny"]) }),
  z.strictObject({ kind: z.literal("publish"), decision: z.enum(["approve", "deny"]) }),
  z.strictObject({ kind: z.literal("import"), decision: z.enum(["approve", "deny"]) }),
]);
export type TrustAnswer = z.infer<typeof TrustAnswerSchema>;
export type TrustOutcome = "approved" | "denied" | "expired";

export interface TrustAsk {
  ownerId: string;
  viewId: string;
  /** The view's name, as the prompt names it. */
  viewName: string;
  scope: AppOsRiskyScope;
  installation: string;
  /** Runs the waiting action once the owner approves. Its failures are logged only. */
  retry?: () => Promise<unknown>;
}

/** An owner-made block asks for bridge powers. */
export interface GrantAsk {
  ownerId: string;
  /** The block's type, `owner.<slug>`: one open prompt per block. */
  block: string;
  /** The block's name, as the prompt names it. */
  blockName: string;
  capabilities: OwnerBlockCapability[];
  /** Records the approval. False when the block changed meanwhile. */
  apply(): Promise<boolean>;
}

/** The owner is about to publish. Nothing is sent until they approve. */
export interface PublishAsk {
  ownerId: string;
  /** What is published where: one open prompt per key. */
  key: string;
  title: string;
  destination: "page" | "gallery";
  /** Sources whose values will be public (pages only). */
  sources: string[];
  /** A few lines of what will be public. */
  sample: string[];
  risky: AppOsRiskyScope[];
  /** Mints the one-time token the publish route requires. */
  mint(): string;
}

/** The owner is about to install a gallery item. */
export interface ImportAsk {
  ownerId: string;
  listingId: string;
  name: string;
  what: "view" | "space" | "block";
  risky: AppOsRiskyScope[];
  apps: string[];
  capabilities: OwnerBlockCapability[];
  /** Installs it. False when it could not be installed. */
  apply(): Promise<boolean>;
}

type Opening = ({ kind: "permission" } & TrustAsk) | ({ kind: "grant" } & GrantAsk) | ({ kind: "publish" } & PublishAsk) | ({ kind: "import" } & ImportAsk);
type Pending = Opening & { id: string; expiresAt: number };

interface TrustLog {
  warn(message: string, detail?: Record<string, string>): void;
}

export class TrustBroker {
  private readonly pending = new Map<string, Pending>();
  private readonly permissions: Pick<ViewPermissions, "grant">;
  private readonly broadcast: (ownerId: string, frame: unknown) => void;
  private readonly log: TrustLog;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxPending: number;

  constructor(options: {
    permissions: Pick<ViewPermissions, "grant">;
    broadcast(ownerId: string, frame: unknown): void;
    log: TrustLog;
    now?: () => number;
    ttlMs?: number;
    maxPending?: number;
  }) {
    this.permissions = options.permissions;
    this.broadcast = options.broadcast;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? TRUST_TTL_MS;
    this.maxPending = options.maxPending ?? MAX_PENDING;
  }

  get size(): number {
    return this.pending.size;
  }

  /** Opens a prompt, or reuses the open one for the same view and scope (its action is replaced). Returns its id. */
  ask(input: TrustAsk): string {
    return this.open({ kind: "permission", ...input }, (entry) => entry.kind === "permission" && entry.viewId === input.viewId && entry.scope === input.scope);
  }

  /** Opens a grant prompt for an owner-made block, or reuses the open one for that block. */
  askGrant(input: GrantAsk): string {
    const capabilities = OwnerBlockCapabilitySchema.array().min(1).parse(input.capabilities);
    return this.open({ kind: "grant", ...input, capabilities }, (entry) => entry.kind === "grant" && entry.block === input.block);
  }

  /** Opens the publish prompt for one target and destination, or reuses the open one. */
  askPublish(input: PublishAsk): string {
    return this.open({ kind: "publish", ...input }, (entry) => entry.kind === "publish" && entry.key === input.key);
  }

  /** Opens the import prompt for one gallery item, or reuses the open one. */
  askImport(input: ImportAsk): string {
    return this.open({ kind: "import", ...input }, (entry) => entry.kind === "import" && entry.listingId === input.listingId);
  }

  private open(input: Opening, same: (entry: Pending) => boolean): string {
    this.sweep();
    const existing = [...this.pending.values()].find((entry) => entry.ownerId === input.ownerId && same(entry));
    if (existing) {
      Object.assign(existing, input, { id: existing.id, expiresAt: this.now() + this.ttlMs });
      this.send(input.ownerId, this.requestFrame(existing));
      return existing.id;
    }
    const owned = [...this.pending.values()].filter((entry) => entry.ownerId === input.ownerId);
    if (owned.length >= MAX_PER_OWNER) this.resolve(owned[0]!, "expired");
    if (this.pending.size >= this.maxPending) this.resolve(this.pending.values().next().value!, "expired");
    const entry: Pending = { ...input, id: `tr_${randomBytes(8).toString("hex")}`, expiresAt: this.now() + this.ttlMs };
    this.pending.set(entry.id, entry);
    this.send(input.ownerId, this.requestFrame(entry));
    return entry.id;
  }

  /** The owner's answer from their own socket. Null when there is nothing of theirs to answer. */
  async answer(ownerId: string, id: string, answer: TrustAnswer): Promise<TrustOutcome | null> {
    this.sweep();
    const entry = this.pending.get(id);
    if (!entry || entry.ownerId !== ownerId || entry.kind !== answer.kind) return null;
    this.pending.delete(id);
    if (answer.decision === "deny") return this.finish(entry, "denied");
    let granted = false;
    let token: string | undefined;
    try {
      if (entry.kind === "publish") {
        token = entry.mint();
        granted = true;
      } else {
        granted = entry.kind === "grant" || entry.kind === "import"
          ? await entry.apply()
          : await this.permissions.grant(entry.ownerId, entry.viewId, entry.scope, entry.installation);
      }
    } catch (error) {
      this.log.warn("[blackboard/trust] grant failed", { error: error instanceof Error ? error.name : "unknown" });
    }
    // The view changed meanwhile (scope dropped, view deleted): nothing is granted.
    if (!granted) return this.finish(entry, "expired");
    this.finish(entry, "approved", token);
    if (entry.kind === "permission" && entry.retry) {
      entry.retry().catch((error: unknown) => this.log.warn("[blackboard/trust] approved action failed", { error: error instanceof Error ? error.name : "unknown" }));
    }
    return "approved";
  }

  /** Open prompts of one owner, sent to a shell that connects after they were asked. */
  frames(ownerId: string): string[] {
    this.sweep();
    return [...this.pending.values()].filter((entry) => entry.ownerId === ownerId).map((entry) => JSON.stringify(this.requestFrame(entry)));
  }

  /** Expires prompts past their time. Called on every use and by the startup timer. */
  sweep(): void {
    const now = this.now();
    for (const entry of [...this.pending.values()]) {
      if (entry.expiresAt <= now) this.resolve(entry, "expired");
    }
  }

  /** Drops every prompt; the hub's own shutdown notice tells the shells. */
  close(): void {
    this.pending.clear();
  }

  private resolve(entry: Pending, outcome: TrustOutcome): void {
    this.pending.delete(entry.id);
    this.finish(entry, outcome);
  }

  private finish(entry: Pending, outcome: TrustOutcome, token?: string): TrustOutcome {
    this.send(entry.ownerId, { type: "trust.resolved", id: entry.id, outcome, ...(token ? { token } : {}) });
    return outcome;
  }

  private requestFrame(entry: Pending) {
    if (entry.kind === "publish") {
      return {
        type: "trust.request",
        request: {
          kind: "publish", id: entry.id, title: entry.title.slice(0, 60), destination: entry.destination,
          sources: entry.sources.slice(0, 40), sample: entry.sample.slice(0, 5).map((line) => line.slice(0, 120)), risky: entry.risky,
        },
      };
    }
    if (entry.kind === "import") {
      return {
        type: "trust.request",
        request: { kind: "import", id: entry.id, name: entry.name.slice(0, 60), what: entry.what, risky: entry.risky, apps: entry.apps.slice(0, 20), capabilities: entry.capabilities },
      };
    }
    if (entry.kind === "grant") {
      return { type: "trust.request", request: { kind: "grant", id: entry.id, block: entry.blockName.slice(0, 60), capabilities: entry.capabilities } };
    }
    return { type: "trust.request", request: { kind: "permission", id: entry.id, view: entry.viewName.slice(0, 60), scope: entry.scope } };
  }

  private send(ownerId: string, frame: unknown): void {
    try {
      this.broadcast(ownerId, frame);
    } catch (error) {
      this.log.warn("[blackboard/trust] notify failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
}
