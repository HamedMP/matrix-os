import { randomBytes } from "node:crypto";
import type { TerminalRef } from "@matrix-os/contracts";
import type { TerminalAgentRuntime } from "./agents.js";
import type { TerminalAgentRegistry } from "./registry.js";
import { terminalRefKey, type TerminalAgentStatusSource } from "./status-source.js";
import type { TerminalAgentStatus } from "./verbs.js";

type ChildIdentity = { child: TerminalRef; incarnation?: string; sentAt?: number; interveningWork: boolean };
export type TerminalChildWaitObservation = ChildIdentity & (
  | { kind: "status"; status: Exclude<TerminalAgentStatus, "working">; reportedAt: string }
  | { kind: "exit" }
);
type Change = { child: TerminalRef; status?: TerminalAgentStatus; exited?: boolean; reported?: boolean };
export type TerminalChildrenWaitResult =
  | ({ reason: "changed"; observations: readonly TerminalChildWaitObservation[]; cursor: string } & Change)
  | { reason: "idle" | "none" }
  | { reason: "timeout"; cursor?: string };

interface Fact {
  ref: TerminalRef;
  incarnation?: string;
  live: boolean;
  reports: number;
  sentAt?: number;
  report?: { status: TerminalAgentStatus; reportedAt: string };
}
type Snapshot = Map<string, Fact>;
const MAX_BASELINES = 256;
const BASELINE_TTL_MS = 10 * 60_000;

/** Compare the entire poll before choosing the legacy single-child wake. */
function changes(before: Snapshot, after: Snapshot) {
  const observations: TerminalChildWaitObservation[] = [];
  let first: Change | undefined;
  for (const [key, previous] of before) {
    const current = after.get(key);
    if (previous.live && !current?.live) {
      first ??= { child: previous.ref, exited: true };
      observations.push({ kind: "exit", child: previous.ref, incarnation: previous.incarnation,
        sentAt: current?.sentAt ?? previous.sentAt, interveningWork: previous.report?.status === "working" });
    }
  }
  for (const [key, current] of after) {
    const previous = before.get(key);
    if (current.live && current.reports !== (previous?.reports ?? 0)) first ??= { child: current.ref, reported: true };
    const report = current.report;
    if (!report || report.status === "working") continue;
    if (previous?.report?.status === report.status && previous.report.reportedAt === report.reportedAt
        && previous.sentAt === current.sentAt) continue;
    observations.push({ kind: "status", child: current.ref, incarnation: current.incarnation, sentAt: current.sentAt,
      status: report.status, reportedAt: report.reportedAt, interveningWork: previous?.report?.status === "working" });
    first ??= { child: current.ref, status: report.status };
  }
  return { first, observations };
}

export function createChildWaitPoller(options: {
  registry: TerminalAgentRegistry; runtime: TerminalAgentRuntime; status: TerminalAgentStatusSource;
  reportCounts: ReadonlyMap<string, number>; now: () => number; sleep: (ms: number) => Promise<void>; closing: AbortSignal;
}) {
  // Immutable, parent-bound check-ins. A retry or concurrent reader cannot rewrite another cursor's point in time.
  const baselines = new Map<string, { parent: string; facts: Snapshot; expires: number }>();
  const save = (parent: string, facts: Snapshot) => {
    const cursor = `wc_${randomBytes(16).toString("hex")}`;
    const now = options.now();
    baselines.set(cursor, { parent, facts, expires: now + BASELINE_TTL_MS });
    for (const [key, entry] of baselines) {
      if (baselines.size <= MAX_BASELINES && entry.expires > now) break;
      baselines.delete(key);
    }
    return cursor;
  };
  async function snapshot(parent: TerminalRef, previous?: Snapshot): Promise<Snapshot> {
    const [children, workspaces, statuses] = await Promise.all([
      options.registry.children(parent), options.runtime.listWorkspaces(), options.status.list(),
    ]);
    const tabs = new Map(workspaces.flatMap(workspace => workspace.tabs.filter(tab => tab.accessScope === "owner")
      .map(tab => [terminalRefKey({ workspaceId: workspace.id, tabId: tab.id }), tab] as const)));
    const facts: Snapshot = new Map();
    for (const child of children) {
      const refKey = terminalRefKey(child.ref);
      const tab = tabs.get(refKey);
      const incarnation = child.incarnation ?? tab?.incarnation;
      const key = `${refKey}:${incarnation ?? ""}`;
      const before = previous?.get(key);
      const verified = tab && tab.incarnation === incarnation;
      const live = Boolean(verified && tab.status !== "exited" && tab.status !== "failed");
      const sentAt = options.status.sentAt?.(child.ref) ?? before?.sentAt;
      const entry = statuses.get(refKey);
      // Only a report verifiably later than the last send settles the new task.
      // Preserve the last known report across an unavailable status read on this same turn.
      // An untimed report (D58) never settles a child: it cannot show it came after the send.
      const reportedAt = entry?.reportedAt;
      const reportTime = reportedAt ? Date.parse(reportedAt) : undefined;
      const latest = entry && reportedAt && verified && terminalRefKey(entry.ref) === refKey && reportTime !== undefined && Number.isFinite(reportTime)
        && (sentAt === undefined || reportTime > sentAt) ? entry : undefined;
      const report = latest && reportedAt ? { status: latest.status, reportedAt }
        : !entry && live && before?.sentAt === sentAt ? before?.report : undefined;
      facts.set(key, { ref: child.ref, live, incarnation, sentAt, report, reports: options.reportCounts.get(refKey) ?? 0 });
    }
    return facts;
  }
  return async (parent: TerminalRef, input: { mode: "any" | "all"; timeoutMs: number; signal?: AbortSignal; cursor?: string })
    : Promise<TerminalChildrenWaitResult> => {
    const deadline = options.now() + input.timeoutMs;
    const parentKey = terminalRefKey(parent);
    const saved = input.cursor ? baselines.get(input.cursor) : undefined;
    let seen = saved?.parent === parentKey && saved.expires > options.now() ? saved.facts : await snapshot(parent);
    if (!seen.size) return { reason: "none" };
    const timeout = (): TerminalChildrenWaitResult => ({ reason: "timeout", cursor: save(parentKey, seen) });
    for (;;) {
      if (input.signal?.aborted || options.closing.aborted) return timeout();
      const current = await snapshot(parent, seen);
      if (input.signal?.aborted || options.closing.aborted || (input.timeoutMs > 0 && options.now() > deadline)) return timeout();
      if (input.mode === "any") {
        const { first, observations } = changes(seen, current);
        if (first) return { reason: "changed", ...first, observations, cursor: save(parentKey, current) };
      } else if (![...current.values()].some(child => child.live && (!child.report || child.report.status === "working"))) {
        return { reason: "idle" };
      }
      seen = current;
      const remaining = deadline - options.now();
      if (remaining <= 0) return timeout();
      await options.sleep(Math.min(1_000, remaining));
    }
  };
}
