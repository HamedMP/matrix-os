import { createHash } from "node:crypto";
import {
  GUARDIAN_WATCHED_SERVICES,
  IncidentSummarySchema,
  type IncidentSummary,
} from "@matrix-os/contracts/onboarding-guardian";
import { SIGNAL, classifyLine } from "./classify.js";

/**
 * Cheap pattern rules for the VPS guardian (spec 2711, "VPS Guardian").
 * `evaluateLine` does no I/O: it updates the caller's state and returns at
 * most one fixed-schema summary built only from rule metadata.
 */

export type GuardianService = (typeof GUARDIAN_WATCHED_SERVICES)[number];
export type GuardianRuleId =
  | "crash_loop"
  | "http_5xx_burst"
  | "provider_auth_failed"
  | "chat_run_failed"
  | "app_build_failed"
  | "repeated_action_failure";

export const RING_BUFFER_LINES = 500;
export const MAX_SUMMARIES_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const MAX_COUNT = 10_000;

interface RuleDefinition {
  id: GuardianRuleId;
  signal: number;
  threshold: number;
  windowMs: number;
  /** Count only lines with the same action. */
  perAction?: boolean;
}

/** Evaluated in this order; the first rule that fires wins for a line. */
const RULES: readonly RuleDefinition[] = [
  { id: "crash_loop", signal: SIGNAL.processExit, threshold: 3, windowMs: 5 * 60_000 },
  { id: "chat_run_failed", signal: SIGNAL.chatRunFailed, threshold: 1, windowMs: 0 },
  { id: "provider_auth_failed", signal: SIGNAL.providerAuth, threshold: 1, windowMs: 0 },
  { id: "app_build_failed", signal: SIGNAL.appBuildFailed, threshold: 1, windowMs: 0 },
  { id: "http_5xx_burst", signal: SIGNAL.http5xx, threshold: 10, windowMs: 60_000 },
  { id: "repeated_action_failure", signal: SIGNAL.actionFailure, threshold: 3, windowMs: 5 * 60_000, perAction: true },
];

interface Entry {
  at: number;
  kinds: number;
  action: string;
}

/** Fixed-size ring of the last signal-bearing lines; holds signals, never text. */
class LineRing {
  private readonly entries: Entry[] = [];
  private next = 0;

  push(entry: Entry): void {
    if (this.entries.length < RING_BUFFER_LINES) this.entries.push(entry);
    else this.entries[this.next] = entry;
    this.next = (this.next + 1) % RING_BUFFER_LINES;
  }

  count(signal: number, since: number, action?: string): number {
    let total = 0;
    for (const entry of this.entries) {
      if ((entry.kinds & signal) !== 0 && entry.at >= since && (action === undefined || entry.action === action)) total += 1;
    }
    return total;
  }

  size(): number {
    return this.entries.length;
  }
}

export interface WatcherIdentity {
  handle: string;
  clerkUserId: string;
}

export interface RuleState {
  readonly identity: WatcherIdentity;
  readonly phase: IncidentSummary["phase"];
  readonly maxSummariesPerHour: number;
  /** One ring per watched service: a fixed, closed set of keys. */
  readonly rings: Record<GuardianService, LineRing>;
  readonly lastFired: Partial<Record<GuardianRuleId, number>>;
  /** Fire times inside the last hour; never longer than maxSummariesPerHour. */
  fires: number[];
}

export interface RuleStateOptions {
  /** A VPS exists, so the owner is at least in first run; central reads the live phase itself. */
  phase?: IncidentSummary["phase"];
  maxSummariesPerHour?: number;
}

export function createRuleState(identity: WatcherIdentity, options: RuleStateOptions = {}): RuleState {
  const rings = Object.fromEntries(GUARDIAN_WATCHED_SERVICES.map((name) => [name, new LineRing()])) as Record<GuardianService, LineRing>;
  return {
    identity,
    phase: options.phase ?? "first_run",
    maxSummariesPerHour: options.maxSummariesPerHour ?? MAX_SUMMARIES_PER_HOUR,
    rings,
    lastFired: {},
    fires: [],
  };
}

export function unitBufferSizes(state: RuleState): number[] {
  return GUARDIAN_WATCHED_SERVICES.map((name) => state.rings[name].size());
}

/** `matrix-gateway.service` or `matrix-gateway` to a watched service, else null. */
export function normalizeUnit(unit: string): GuardianService | null {
  const name = unit.endsWith(".service") ? unit.slice(0, -".service".length) : unit;
  return (GUARDIAN_WATCHED_SERVICES as readonly string[]).includes(name) ? name as GuardianService : null;
}

export function fingerprintOf(errorClass: string, service: GuardianService): string {
  return createHash("sha256").update(`${errorClass}:${service}`).digest("hex").slice(0, 16);
}

function errorClassOf(rule: GuardianRuleId, chatCategory: string): string {
  switch (rule) {
    case "crash_loop": return "service_crash_loop";
    case "http_5xx_burst": return "http_5xx";
    case "provider_auth_failed": return "provider_auth";
    case "chat_run_failed": return `chat_run_${chatCategory}`;
    case "app_build_failed": return "app_build_failed";
    case "repeated_action_failure": return "action_failure";
  }
}

function rateAllows(state: RuleState, rule: GuardianRuleId, at: number): boolean {
  state.fires = state.fires.filter((firedAt) => at - firedAt < HOUR_MS);
  const last = state.lastFired[rule];
  if (last !== undefined && at - last < HOUR_MS) return false;
  return state.fires.length < state.maxSummariesPerHour;
}

export function evaluateLine(
  state: RuleState,
  line: { unit: string; message: string; at: number },
): IncidentSummary | null {
  const service = normalizeUnit(line.unit);
  if (!service || !Number.isFinite(line.at)) return null;
  const signals = classifyLine(line.message);
  // Only signal lines enter the ring, so a chatty unit cannot evict the signals a rule counts.
  if (signals.kinds === 0) return null;
  const ring = state.rings[service];
  ring.push({ at: line.at, kinds: signals.kinds, action: signals.action });

  for (const rule of RULES) {
    if ((signals.kinds & rule.signal) === 0) continue;
    if (!rateAllows(state, rule.id, line.at)) continue;
    const count = ring.count(rule.signal, line.at - rule.windowMs, rule.perAction ? signals.action : undefined);
    if (count < rule.threshold) continue;
    const errorClass = errorClassOf(rule.id, signals.chatCategory);
    const parsed = IncidentSummarySchema.safeParse({
      handle: state.identity.handle,
      clerkUserId: state.identity.clerkUserId,
      ruleId: rule.id,
      errorClass,
      phase: state.phase,
      service,
      action: signals.action,
      count: Math.min(count, MAX_COUNT),
      fingerprint: fingerprintOf(errorClass, service),
      at: new Date(line.at).toISOString(),
    });
    if (!parsed.success) return null;
    state.lastFired[rule.id] = line.at;
    state.fires.push(line.at);
    return parsed.data;
  }
  return null;
}
