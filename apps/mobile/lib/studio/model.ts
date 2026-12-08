// swarm-stub: @matrix-os/ui/studio/model from WS-3
// DOM-free Studio derivations for the phone. When WS-3 lands its model subpath,
// these move there (spec 2794 MB-F5) and this file re-exports them.

import type { MatrixComputer } from "@matrix-os/contracts";

/** How long a summary stays fresh before its dot reads "as of …" (spec 2794 §4 Liveness). */
export const STALE_AFTER_MS = 60_000;
/** At most this many summary requests in flight (spec 2794 MB-S1). */
export const SUMMARY_MAX_IN_FLIGHT = 6;

export type ComputerStatus = "online" | "working" | "reconnecting" | "offline" | "sleeping";
export type SessionStatus = "working" | "needs_you" | "done" | "failed" | "idle" | "offline";
export type SessionKind = "terminal" | "chat" | "agent";

export interface StudioComputer {
  /** `handle:slot`; unique across the owner's computers. */
  id: string;
  handle: string;
  slot: string;
  label: string;
  kind: MatrixComputer["kind"] | "self_hosted";
  availability: MatrixComputer["availability"];
  /** Absolute gateway URL for this computer. */
  baseUrl: string;
}

export interface StudioSession {
  /** Unique within the computer (terminal ref `workspaceId:tabId`, chat id, …). */
  id: string;
  computerId: string;
  kind: SessionKind;
  name: string;
  agent?: string;
  project?: string;
  status: SessionStatus;
  /** Terminal tab revision, for revision-checked renames. */
  revision?: number;
  lastActivityAt?: number;
}

export interface ComputerSummary {
  computerId: string;
  running: number;
  needsYou: number;
  sessions: StudioSession[];
  /** When this summary was read (epoch ms). */
  asOf: number;
}

export type SummaryState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ok"; summary: ComputerSummary };

export function computerIdOf(handle: string, slot: string): string {
  return `${handle}:${slot}`;
}

export function formatBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}

export function computerCardStatus(
  computer: Pick<StudioComputer, "availability">,
  state: SummaryState,
  view: "connected" | "reconnecting" | "offline" | "asleep" = "connected",
): ComputerStatus {
  if (view === "asleep") return "sleeping";
  if (computer.availability === "unavailable" || view === "offline") return "offline";
  if (computer.availability === "starting" || view === "reconnecting") return "reconnecting";
  if (state.kind === "error") return "reconnecting";
  if (state.kind === "ok" && state.summary.running > 0) return "working";
  return "online";
}

export function computerCardCaption(status: ComputerStatus, state: SummaryState): string {
  if (status === "offline") return "Offline";
  if (status === "sleeping") return "Asleep";
  if (state.kind === "error") return "Can't reach";
  if (status === "reconnecting") return "Reconnecting";
  if (state.kind === "loading") return "Checking…";
  return state.summary.running > 0 ? `${state.summary.running} running` : "Nothing running";
}

export interface StudioTotals {
  running: number;
  needsYou: number;
  /** Computers whose summary answered. */
  known: number;
  /** Computers still loading or failing. */
  unknown: number;
}

export function studioTotals(states: readonly SummaryState[]): StudioTotals {
  const totals: StudioTotals = { running: 0, needsYou: 0, known: 0, unknown: 0 };
  for (const state of states) {
    if (state.kind !== "ok") {
      totals.unknown += 1;
      continue;
    }
    totals.known += 1;
    totals.running += state.summary.running;
    totals.needsYou += state.summary.needsYou;
  }
  return totals;
}

/** The Studio header line. Never claims "Nothing running" over computers that did not answer. */
export function studioSubtitle(totals: StudioTotals): string {
  if (totals.known === 0 && totals.unknown === 0) return "No computers yet";
  if (totals.known === 0) return "Checking computers…";
  const parts: string[] = [];
  if (totals.running > 0) parts.push(`${totals.running} running`);
  if (totals.needsYou > 0) parts.push(`${totals.needsYou} ${totals.needsYou === 1 ? "needs" : "need"} you`);
  if (parts.length === 0) parts.push("Nothing running");
  if (totals.unknown > 0) parts.push(`${totals.unknown} ${totals.unknown === 1 ? "computer" : "computers"} not answering`);
  return parts.join(" · ");
}

/** `null` while fresh; otherwise "as of 2m". */
export function summaryAgeLabel(asOf: number, now: number): string | null {
  const age = now - asOf;
  if (age < STALE_AFTER_MS) return null;
  const minutes = Math.floor(age / 60_000);
  if (minutes < 60) return `as of ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `as of ${hours}h`;
  return `as of ${Math.floor(hours / 24)}d`;
}

export function sessionStatusFromTerminal(terminal: {
  status: "active" | "exited" | "degraded";
  visualStatus: "running" | "waiting" | "idle";
}): SessionStatus {
  if (terminal.status === "exited") return "done";
  if (terminal.status === "degraded") return "failed";
  if (terminal.visualStatus === "running") return "working";
  if (terminal.visualStatus === "waiting") return "needs_you";
  return "idle";
}

/** Runs `fn` over `items` with at most `limit` calls in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index] as T, index) };
      } catch (reason: unknown) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.all(workers);
  return results;
}
