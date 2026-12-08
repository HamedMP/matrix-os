// The event filter behind a children wait (spec 2772 X2). Each child's last
// delivered state is kept in a baseline; a poll is compared child by child, so a
// change nobody asked for in one child never hides a requested change in another.
import { randomBytes } from "node:crypto";
import type { TerminalRef } from "@matrix-os/contracts";
import type { TerminalWaitRequest } from "@matrix-os/contracts/terminal-engine";
import type { TerminalAgentStatus } from "../terminal-agent/verbs.js";

export type WaitUntil = TerminalWaitRequest["until"][number];

/** What a wait knows about one child: whether its terminal runs and what its agent last reported. */
export interface ChildFact { ref: TerminalRef; live: boolean; status?: TerminalAgentStatus; reports?: number }
export type ChildBaseline = ReadonlyMap<string, ChildFact>;

export interface ChildEvent {
  child: TerminalRef;
  events: WaitUntil[];
  exited: boolean;
  status?: TerminalAgentStatus;
}

/** The `until` events an agent status means: idle is a finished turn; error, like blocked, needs a person. */
export function statusEvents(status: TerminalAgentStatus | undefined): WaitUntil[] {
  if (status === "done" || status === "idle") return ["done"];
  if (status === "blocked" || status === "error") return ["blocked", "needs-you"];
  return [];
}

function childEvent(before: ChildFact, after: ChildFact | undefined): ChildEvent | null {
  // A child whose record is gone was removed: that is its exit.
  if (before.live && !after?.live) return { child: before.ref, events: ["exit"], exited: true };
  if (!after?.live || after.status === before.status) return null;
  const events = statusEvents(after.status);
  // The same kind of stop (done then idle, blocked then error) is one event, not two.
  if (events.length === 0 || events[0] === statusEvents(before.status)[0]) return null;
  return { child: after.ref, events, exited: false, ...(after.status ? { status: after.status } : {}) };
}

/** Consume one report, leaving simultaneous reports and status changes for the next wait. */
export function takeChildReport(baseline: ChildBaseline, current: ChildBaseline) {
  for (const [key, child] of current) {
    const before = baseline.get(key) ?? { ref: child.ref, live: true };
    const seen = before.reports ?? 0;
    if (child.reports === undefined || child.reports === seen) continue;
    // The producer can evict a counter, in which case its new value may be lower.
    const reports = child.reports > seen ? seen + 1 : child.reports;
    return { child: child.ref, next: new Map(baseline).set(key, { ...before, reports }) };
  }
  return undefined;
}

/**
 * One check-in. Returns the first requested event, if any, and the next baseline:
 * the returned child and every child without a requested event move to the current
 * poll; a child whose requested event was not returned keeps its old state, so the
 * next check-in returns it. A child new to the wait is watched from its start.
 */
export function advanceChildBaseline(
  baseline: ChildBaseline, current: ChildBaseline, until: ReadonlySet<WaitUntil>,
): { match?: ChildEvent; next: ChildBaseline } {
  const next = new Map<string, ChildFact>();
  let match: ChildEvent | undefined;
  for (const key of new Set([...baseline.keys(), ...current.keys()])) {
    const after = current.get(key);
    const before = baseline.get(key) ?? { ref: after!.ref, live: true };
    const event = childEvent(before, after);
    if (event && event.events.some((name) => until.has(name))) {
      if (match) { next.set(key, before); continue; }
      match = event;
    }
    if (after) next.set(key, after);
  }
  return { ...(match ? { match } : {}), next };
}

/**
 * The agent service saw `child` arrive at `status`, a stop. The service only reports
 * the status a child already had when it saw the child work in between, so a status
 * equal to the baseline's is a new stop, not the old one. The child's baseline moves to
 * `status` either way; a child this wait does not watch, or one that already exited,
 * is left to the facts.
 */
export function observeChildStatus(
  baseline: ChildBaseline, child: TerminalRef, status: TerminalAgentStatus, until: ReadonlySet<WaitUntil>,
): { match?: ChildEvent; next: ChildBaseline } {
  const key = `${child.workspaceId}:${child.tabId}`;
  const before = baseline.get(key);
  if (!before?.live) return { next: baseline };
  const after: ChildFact = { ...before, status };
  const event = childEvent(before.status === status ? { ref: before.ref, live: true } : before, after);
  const next = new Map(baseline).set(key, after);
  return { ...(event && event.events.some((name) => until.has(name)) ? { match: event } : {}), next };
}

export const MAX_CHILD_WAIT_CURSORS = 256;
const CHILD_WAIT_CURSOR_TTL_MS = 10 * 60_000;

/**
 * Baselines kept between two waits by the same waiter, under a short cursor the
 * caller passes back. Bounded: 256 cursors, oldest first out, 10 minutes each.
 */
export class ChildWaitCursors {
  private readonly entries = new Map<string, { waiter: string; baseline: ChildBaseline; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }

  read(cursor: string | undefined, waiter: string): ChildBaseline | undefined {
    const entry = cursor ? this.entries.get(cursor) : undefined;
    return entry && entry.waiter === waiter && entry.expiresAt > this.now() ? entry.baseline : undefined;
  }

  /** Keeps `baseline` under the caller's cursor when it is still theirs, else under a new one. */
  save(cursor: string | undefined, waiter: string, baseline: ChildBaseline): string {
    const id = cursor && this.read(cursor, waiter) ? cursor : `wc_${randomBytes(16).toString("hex")}`;
    this.entries.delete(id);
    this.entries.set(id, { waiter, baseline, expiresAt: this.now() + CHILD_WAIT_CURSOR_TTL_MS });
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MAX_CHILD_WAIT_CURSORS && entry.expiresAt > this.now()) break;
      this.entries.delete(key);
    }
    return id;
  }
}
