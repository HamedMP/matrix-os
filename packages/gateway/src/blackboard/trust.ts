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
 */
import { randomBytes } from "node:crypto";
import { z } from "zod/v4";
import type { AppOsRiskyScope } from "@matrix-os/contracts/app-os";
import type { ViewPermissions } from "./ops/permissions.js";

export const TRUST_TTL_MS = 10 * 60_000;
const MAX_PENDING = 256;
const MAX_PER_OWNER = 8;

export const TrustIdSchema = z.string().regex(/^tr_[a-f0-9]{16}$/);
export const TrustAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("permission"), decision: z.enum(["approve", "deny"]) }),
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

interface Pending extends TrustAsk {
  id: string;
  expiresAt: number;
}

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
    this.sweep();
    const same = [...this.pending.values()].find((entry) => entry.ownerId === input.ownerId && entry.viewId === input.viewId && entry.scope === input.scope);
    if (same) {
      Object.assign(same, { retry: input.retry, viewName: input.viewName, installation: input.installation, expiresAt: this.now() + this.ttlMs });
      this.send(input.ownerId, this.requestFrame(same));
      return same.id;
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
    if (!entry || entry.ownerId !== ownerId) return null;
    this.pending.delete(id);
    if (answer.decision === "deny") return this.finish(entry, "denied");
    let granted = false;
    try {
      granted = await this.permissions.grant(entry.ownerId, entry.viewId, entry.scope, entry.installation);
    } catch (error) {
      this.log.warn("[blackboard/trust] grant failed", { error: error instanceof Error ? error.name : "unknown" });
    }
    // The view changed meanwhile (scope dropped, view deleted): nothing is granted.
    if (!granted) return this.finish(entry, "expired");
    this.finish(entry, "approved");
    if (entry.retry) {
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

  private finish(entry: Pending, outcome: TrustOutcome): TrustOutcome {
    this.send(entry.ownerId, { type: "trust.resolved", id: entry.id, outcome });
    return outcome;
  }

  private requestFrame(entry: Pending) {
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
