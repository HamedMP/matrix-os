/**
 * The in-memory compose turn registry (spec 2797 → Resource limits, Concurrency).
 *
 * - 1 running turn per view, 3 per owner, 30 started a minute per owner.
 *   `admit` checks and records in one synchronous step, so parallel requests
 *   cannot both pass: the gateway is single-threaded.
 * - At most 256 turns: finished turns are swept 10 minutes after they end,
 *   waiting turns (a `views_ask` that timed out) 10 minutes after they stop.
 *   A full registry evicts the oldest finished turn, never a running one.
 * - At most 256 owners in the rate window; an owner with no turns and no
 *   starts in the last minute is dropped first.
 */
import { randomBytes } from "node:crypto";
import type { TurnDraft } from "./compose-drafts.js";

export const COMPOSE_LIMITS = Object.freeze({
  perView: 1,
  perOwner: 3,
  perMinute: 30,
  maxTurns: 256,
  maxOwners: 256,
  turnMs: 90_000,
  askMs: 120_000,
  keepMs: 10 * 60_000,
});
export type ComposeLimits = typeof COMPOSE_LIMITS;

export type TurnState = "running" | "waiting" | "done" | "failed" | "stopped";

export interface PendingAsk {
  questionId: string;
  text: string;
  options: string[];
  resolve?: (answer: string | null) => void;
}

export interface ComposeTurn {
  id: string;
  ownerId: string;
  /** The view the turn's draft changes (a new view's id for a new view). */
  viewId: string;
  text: string;
  state: TurnState;
  /** True once `views_commit` succeeded: the tools stop answering. */
  committed: boolean;
  draft: TurnDraft;
  controller: AbortController;
  ask: PendingAsk | null;
  endedAt: number | null;
  result?: { revision: number | null; summary: string; reply?: string };
  error?: { code: string; message: string };
}

export class ComposeLimitError extends Error {
  constructor(readonly code: "view_busy" | "owner_busy" | "rate_limited" | "full" | "closed") {
    super(code);
    this.name = "ComposeLimitError";
  }
}

export function newTurnId(): string {
  return `turn_${randomBytes(12).toString("hex")}`;
}

export class ComposeTurnRegistry {
  private readonly turns = new Map<string, ComposeTurn>();
  private readonly starts = new Map<string, number[]>();
  private closed = false;

  constructor(private readonly limits: ComposeLimits = COMPOSE_LIMITS, private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.turns.size;
  }

  /** Checks every limit and records the turn in one synchronous step. */
  admit(input: { ownerId: string; viewId: string; text: string; draft: TurnDraft }): ComposeTurn {
    if (this.closed) throw new ComposeLimitError("closed");
    const now = this.now();
    this.sweep(now);
    const owned = [...this.turns.values()].filter((turn) => turn.ownerId === input.ownerId);
    if (owned.some((turn) => turn.viewId === input.viewId && (turn.state === "running" || turn.state === "waiting"))) throw new ComposeLimitError("view_busy");
    if (owned.filter((turn) => turn.state === "running").length >= this.limits.perOwner) throw new ComposeLimitError("owner_busy");
    const recent = (this.starts.get(input.ownerId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= this.limits.perMinute) throw new ComposeLimitError("rate_limited");
    if (this.turns.size >= this.limits.maxTurns && !this.evictFinished()) throw new ComposeLimitError("full");
    if (!this.starts.has(input.ownerId) && this.starts.size >= this.limits.maxOwners) this.evictOwner(now);
    this.starts.set(input.ownerId, [...recent, now]);
    const turn: ComposeTurn = {
      id: newTurnId(), ownerId: input.ownerId, viewId: input.viewId, text: input.text, state: "running", committed: false,
      draft: input.draft, controller: new AbortController(), ask: null, endedAt: null,
    };
    this.turns.set(turn.id, turn);
    return turn;
  }

  /** Resuming a waiting turn is not a new start, but it counts as running again. */
  resume(turn: ComposeTurn): void {
    if (this.closed) throw new ComposeLimitError("closed");
    const running = [...this.turns.values()].filter((entry) => entry.ownerId === turn.ownerId && entry.state === "running").length;
    if (running >= this.limits.perOwner) throw new ComposeLimitError("owner_busy");
    turn.state = "running";
    turn.endedAt = null;
    turn.controller = new AbortController();
  }

  get(ownerId: string, turnId: string): ComposeTurn | null {
    const turn = this.turns.get(turnId);
    return turn && turn.ownerId === ownerId ? turn : null;
  }

  isLive(ownerId: string, turnId: string): boolean {
    const turn = this.get(ownerId, turnId);
    return turn !== null && turn.state === "running" && !turn.committed;
  }

  end(turn: ComposeTurn, state: Exclude<TurnState, "running">): void {
    turn.state = state;
    turn.endedAt = this.now();
  }

  running(): ComposeTurn[] {
    return [...this.turns.values()].filter((turn) => turn.state === "running" || turn.state === "waiting");
  }

  /** Drops finished turns and expired waits. Returns the waiting turns that expired, so their drafts can be dropped. */
  sweep(now = this.now()): ComposeTurn[] {
    const expired: ComposeTurn[] = [];
    for (const [id, turn] of this.turns) {
      if (turn.state === "running" || turn.endedAt === null || now - turn.endedAt < this.limits.keepMs) continue;
      if (turn.state === "waiting") expired.push(turn);
      this.turns.delete(id);
    }
    for (const [ownerId, starts] of this.starts) {
      const recent = starts.filter((at) => now - at < 60_000);
      if (recent.length === 0) this.starts.delete(ownerId);
      else this.starts.set(ownerId, recent);
    }
    return expired;
  }

  close(): ComposeTurn[] {
    this.closed = true;
    const live = this.running();
    this.turns.clear();
    this.starts.clear();
    return live;
  }

  private evictFinished(): boolean {
    for (const [id, turn] of this.turns) {
      if (turn.state === "done" || turn.state === "failed" || turn.state === "stopped") {
        this.turns.delete(id);
        return true;
      }
    }
    return false;
  }

  private evictOwner(now: number): void {
    for (const [ownerId, starts] of this.starts) {
      const active = [...this.turns.values()].some((turn) => turn.ownerId === ownerId && turn.state === "running");
      if (!active || starts.every((at) => now - at >= 60_000)) {
        this.starts.delete(ownerId);
        return;
      }
    }
    // Every tracked owner is active: drop the oldest window rather than grow.
    const oldest = this.starts.keys().next().value;
    if (oldest !== undefined) this.starts.delete(oldest);
  }
}
