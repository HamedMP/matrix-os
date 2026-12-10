import { randomUUID } from "node:crypto";
import type { CollaborationTeamTerminalControlRequest, CollaborationTeamTerminalInputMode } from "@matrix-os/contracts";

const DEFAULT_MAX_ENTRIES = 256;
const REQUEST_COOLDOWN_MS = 15_000;

interface OwnerRestriction {
  incarnation: string;
  terminalId: string;
  request?: CollaborationTeamTerminalControlRequest;
  nextRequestAt?: number;
}

/**
 * Spec 2710: who may type into a team terminal right now. `shared` (the
 * default, never stored) accepts every editor; `owner` accepts only the
 * owner. The mode is bound to one terminal incarnation, so a replaced
 * process starts shared again. It lives in memory on purpose: after a
 * gateway restart every collaborator reconnects and the owner can take
 * control again, so a lost entry never blocks anyone wrongly.
 */
export class TeamTerminalInputModes {
  private readonly entries = new Map<string, OwnerRestriction>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: { maxEntries?: number; now?: () => number } = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 4_096) throw new RangeError("Invalid input mode capacity");
    this.now = options.now ?? Date.now;
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.size;
  }

  get(scopeId: string, incarnation: string): CollaborationTeamTerminalInputMode {
    return this.entries.get(scopeId)?.incarnation === incarnation ? "owner" : "shared";
  }

  set(scopeId: string, incarnation: string, mode: CollaborationTeamTerminalInputMode, terminalId = ""): void {
    if (mode === "shared") {
      this.entries.delete(scopeId);
      return;
    }
    const existing = this.entries.get(scopeId);
    if (existing?.incarnation === incarnation && existing.terminalId === terminalId) return;
    // A live restriction is never dropped to make room: a new one is refused.
    // The cap is above the per-runtime shared-terminal cap (64).
    if (!existing && this.entries.size >= this.maxEntries) throw new RangeError("Input mode capacity reached");
    this.entries.set(scopeId, { incarnation, terminalId });
  }

  /** Every restriction, so an owner at capacity can drop the ones whose terminals ended. */
  restrictions(): Array<{ scopeId: string; incarnation: string; terminalId: string }> {
    return [...this.entries].map(([scopeId, { incarnation, terminalId }]) => ({ scopeId, incarnation, terminalId }));
  }

  controlRequest(scopeId: string, incarnation: string): CollaborationTeamTerminalControlRequest | undefined {
    const entry = this.entries.get(scopeId);
    return entry?.incarnation === incarnation ? entry.request : undefined;
  }

  requestControl(scopeId: string, incarnation: string, actorId: string) {
    const entry = this.entries.get(scopeId);
    if (entry?.incarnation !== incarnation) return undefined;
    if (entry.request) return entry.request.actorId === actorId ? { request: entry.request, created: false } : undefined;
    const now = this.now();
    if (entry.nextRequestAt !== undefined && now < entry.nextRequestAt) return undefined;
    const request = { id: randomUUID(), incarnation, actorId };
    entry.request = request;
    entry.nextRequestAt = now + REQUEST_COOLDOWN_MS;
    return { request, created: true };
  }

  clearControlRequest(scopeId: string, requestId: string): boolean {
    const entry = this.entries.get(scopeId);
    if (entry?.request?.id !== requestId) return false;
    delete entry.request;
    return true;
  }

  clearScope(scopeId: string): void {
    this.entries.delete(scopeId);
  }

  clear(): void {
    this.entries.clear();
  }
}
