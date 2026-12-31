import { GuardianJourneyPhaseSchema } from "@matrix-os/contracts/onboarding-guardian";
import { KNOWN_CLASS_MAX_RUN_USD, type DiagnoseInput, type DiagnoseResult } from "./agent/diagnose.js";
import type { GuardianToolUser } from "./agent/tools.js";
import { DIAGNOSIS_LEASE_MS, SLACK_RETRY_MS, type CaseStore } from "./case-store.js";
import type { GuardianConfig } from "./config.js";
import type { GuardianCase, GuardianStore } from "./db.js";
import type { FleetResult, FleetTracker } from "./fleet.js";
import type { PlatformClient } from "./platform-client.js";
import type { TriageItem } from "./queue.js";
import { hasTriageSignal, type GuardianSignal } from "./signals.js";
import { formatCaseReport, formatFleetAlert, type CaseReport, type SlackPoster } from "./slack.js";

// Case handling for one triage item: durable dedup, spend reservation,
// diagnosis, the auto-send decision, the platform send, the Slack case,
// fleet patterns and agent memory. Never throws: failures are logged by name.

export const SEND_CONFIDENCE_THRESHOLD = 0.7;
const RETRY_DELAY_MS = 10 * 60_000;
const RETRY_GIVE_UP_MS = 24 * 3_600_000;
/** An unfinished case gets at most this long (DIAGNOSIS_LEASE_MS apart) of sweep re-runs. */
const DIAGNOSIS_GIVE_UP_MS = 2 * 3_600_000;
const RETRY_BATCH = 20;
/** Re-arm delay for a due retry whose user has no detector snapshot yet. */
const SNAPSHOT_WAIT_MS = 60_000;
/** Phases where the user has a Matrix computer; every other known phase is pre-VPS. */
const VPS_PHASES = new Set(["ready", "first_run"]);
/** Answered before the platform reserved a slot; one later retry is allowed. `vps_delivery_failed` (slot spent) is final. */
const RETRYABLE = new Set(["vps_unreachable", "vps_asleep"]);
const UNAVAILABLE = "unavailable";

export interface CaseDeps {
  store: Pick<GuardianStore, "upsertCase" | "reserveSpend" | "settleSpend" | "getMemory" | "saveMemory">;
  cases: CaseStore;
  fleet: Pick<FleetTracker, "recordFleetSignal" | "markPosted" | "claimUnposted">;
  /** Runs one diagnosis; main binds the user's read-only tools. */
  diagnose(input: DiagnoseInput, options: { maxRunUsd: number }): Promise<DiagnoseResult>;
  platform: Pick<PlatformClient, "sendMessage">;
  slack: SlackPoster;
  /** The user's buffered signals, for re-running an unfinished case. */
  recentSignals?(clerkUserId: string): GuardianSignal[];
  /** The user's latest platform snapshot, when the stall detector has one. */
  lookupUser?(clerkUserId: string): GuardianToolUser | undefined;
  config: Pick<GuardianConfig, "autosendPreVps" | "autosendVps" | "dailyBudgetUsd" | "maxRunUsd">;
  now?: () => Date;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}

function ruleIdOf(signal: GuardianSignal): string {
  if (signal.source === "stall") {
    const rule = signal.evidence.find(item => item.kind === "stall_rule")?.ref;
    if (rule) return rule;
  }
  return signal.source;
}

function latest<T>(signals: readonly GuardianSignal[], pick: (signal: GuardianSignal) => T | undefined): T | undefined {
  for (let i = signals.length - 1; i >= 0; i -= 1) {
    const value = pick(signals[i]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The platform snapshot when known, otherwise a minimal summary from the signals. */
function resolveUser(item: TriageItem, signals: readonly GuardianSignal[], deps: CaseDeps): GuardianToolUser {
  const snapshot = deps.lookupUser?.(item.clerkUserId);
  if (snapshot) return snapshot;
  return {
    clerkUserId: item.clerkUserId,
    // Only platform data binds a handle (it scopes log reads); a signal's claim never does.
    handle: null,
    journey: { phase: item.signal.phase ?? latest(signals, signal => signal.phase) ?? "unknown" },
    phaseEnteredAt: item.signal.at,
    stalledSince: null,
    muted: false,
    messagesToday: 0,
  };
}

export type Surface = "vps" | "pre_vps";

/** The user's surface for a phase; null for an unknown or unparseable phase, which never sends. */
function surfaceOf(phase: string): Surface | null {
  if (!GuardianJourneyPhaseSchema.safeParse(phase).success) return null;
  return VPS_PHASES.has(phase) ? "vps" : "pre_vps";
}

function autosendOn(surface: Surface, config: CaseDeps["config"]): boolean {
  return surface === "vps" ? config.autosendVps : config.autosendPreVps;
}

/** Runs a best-effort store step; a failure is logged by name and does not stop the case. */
async function attempt<T>(label: string, step: () => Promise<T>): Promise<T | undefined> {
  try {
    return await step();
  } catch (err: unknown) {
    console.error(`[guardian] ${label} failed:`, errorName(err));
    return undefined;
  }
}

async function recordFleet(deps: CaseDeps, signal: GuardianSignal, now: Date): Promise<FleetResult> {
  try {
    return await deps.fleet.recordFleetSignal(signal.errorClass, signal.clerkUserId, now);
  } catch (err: unknown) {
    console.error("[guardian] fleet tracking failed:", errorName(err));
    return { alert: false, suppressed: false, distinctUsers: 0 };
  }
}

async function postSlack(slack: SlackPoster, text: string, threadTs?: string): Promise<string | null> {
  try {
    return await slack.post(text, threadTs ? { threadTs } : undefined);
  } catch (err: unknown) {
    console.error("[guardian] slack post failed:", errorName(err));
    return null;
  }
}

async function postCase(deps: CaseDeps, row: GuardianCase, report: CaseReport, suppressed: boolean, now: Date): Promise<void> {
  if (suppressed) return;
  const text = formatCaseReport(report);
  const ts = await postSlack(deps.slack, text);
  // R18 blocks any later trigger of this case, so a report Slack did not take is kept for the retry sweep.
  await attempt("case slack update", () => deps.cases.update(row.id, ts !== null ? { slack_ts: ts } : {
    slack_report: text,
    slack_retry_after: new Date(now.getTime() + SLACK_RETRY_MS),
    slack_give_up_at: new Date(now.getTime() + RETRY_GIVE_UP_MS),
  }));
}

interface SendOutcome {
  status: string;
  retry?: { retry_after: Date; give_up_at: Date };
}

async function send(deps: CaseDeps, row: GuardianCase, text: string, surface: Surface, now: Date): Promise<SendOutcome> {
  try {
    // The platform answers `surface_mismatch` (final, not reserved) when it would deliver elsewhere.
    const status = await deps.platform.sendMessage({ clerkUserId: row.clerk_user_id, incidentId: row.id, text, surface });
    if (!RETRYABLE.has(status)) return { status };
    return {
      status,
      retry: { retry_after: new Date(now.getTime() + RETRY_DELAY_MS), give_up_at: new Date(now.getTime() + RETRY_GIVE_UP_MS) },
    };
  } catch (err: unknown) {
    // Without the platform the per-user limits cannot be enforced: Slack only.
    console.error("[guardian] guardian message send failed:", errorName(err));
    return { status: "platform_unavailable" };
  }
}

/** Rejects only when the case could not be saved, so the triage queue releases the item for a retry. */
export async function handleTriage(item: TriageItem, deps: CaseDeps): Promise<void> {
  // C1: no case, spend or post without a server-observed warning or error (stalls and VPS incidents count).
  if (!hasTriageSignal(item.signals.includes(item.signal) ? item.signals : [...item.signals, item.signal])) return;
  // R18: the durable dedup key decides first; an existing case (including one
  // from before a restart) gets no diagnosis, send or Slack post. A new case
  // carries a lease: if it is still unfinished then, the retry sweep re-runs it.
  const now = deps.now?.() ?? new Date();
  const upserted = await deps.store.upsertCase({
    clerkUserId: item.clerkUserId,
    dedupKey: item.key,
    ruleId: ruleIdOf(item.signal),
    errorClass: item.signal.errorClass,
    retryAfter: new Date(now.getTime() + DIAGNOSIS_LEASE_MS),
    giveUpAt: new Date(now.getTime() + DIAGNOSIS_GIVE_UP_MS),
  });
  if (!upserted.created) return;
  try {
    await handleCase(item, upserted.case, deps);
  } catch (err: unknown) {
    console.error("[guardian] case handling failed:", errorName(err));
  }
}

async function handleCase(item: TriageItem, row: GuardianCase, deps: CaseDeps): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const signals = item.signals.includes(item.signal) ? [...item.signals] : [...item.signals, item.signal];
  const { signal } = item;

  const fleet = await recordFleet(deps, signal, now);
  if (fleet.alert && await postSlack(deps.slack, formatFleetAlert(signal.errorClass, fleet.distinctUsers)) !== null) {
    await attempt("fleet alert update", () => deps.fleet.markPosted(signal.errorClass, now));
  }

  const user = resolveUser(item, signals, deps);
  const phase = user.journey.phase;
  const baseReport = {
    clerkUserId: item.clerkUserId,
    caseId: row.id,
    handle: user.handle,
    phase,
    errorClass: signal.errorClass,
    evidence: signals.flatMap(entry => entry.evidence),
  };
  const knownClass = signal.errorClass.startsWith("stall:") || fleet.distinctUsers >= 2;
  const reserved = knownClass ? Math.min(deps.config.maxRunUsd, KNOWN_CLASS_MAX_RUN_USD) : deps.config.maxRunUsd;
  const day = now.toISOString().slice(0, 10);

  if (!await deps.store.reserveSpend(day, reserved, deps.config.dailyBudgetUsd)) {
    await attempt("case update", () => deps.cases.update(row.id, { message_status: "budget_exhausted", retry_after: null, give_up_at: null }));
    await postCase(deps, row, {
      ...baseReport, diagnosis: "diagnosis unavailable (budget)", confidence: null, sentText: null, messageStatus: "budget_exhausted",
    }, fleet.suppressed, now);
    return;
  }

  // From here on a diagnosis result always reaches the send decision and
  // Slack: R18 blocks any later attempt at this case, so a store blip must not
  // abort it. Store steps are logged and skipped instead.
  const { version, ...memory } = await attempt("memory read", () => deps.store.getMemory(item.clerkUserId))
    ?? { notes: "", sessionId: null, resumeCount: 0, version: null };
  const result = await deps.diagnose({ user, signals, memory, knownClass }, { maxRunUsd: deps.config.maxRunUsd });
  const unavailable = result.diagnosis === UNAVAILABLE;

  const text = result.userMessage;
  const surface = surfaceOf(phase);
  const eligible = !unavailable
    && text !== null
    && result.confidence >= SEND_CONFIDENCE_THRESHOLD
    && hasTriageSignal(signals)
    && surface !== null
    && autosendOn(surface, deps.config);
  // The platform also enforces mute; skipping here keeps a muted user's daily slot untouched.
  const shouldSend = eligible && !user.muted;
  const outcome: SendOutcome = shouldSend
    ? await send(deps, row, text, surface, now)
    : { status: unavailable ? "diagnosis_unavailable" : eligible ? "muted" : "not_sent" };
  await attempt("case update", () => deps.cases.update(row.id, {
    diagnosis: result.diagnosis,
    confidence: result.confidence,
    message_status: outcome.status,
    user_message: shouldSend ? text : null,
    surface: shouldSend ? surface : null,
    retry_after: outcome.retry?.retry_after ?? null,
    give_up_at: outcome.retry?.give_up_at ?? null,
  }));
  await postCase(deps, row, {
    ...baseReport,
    diagnosis: unavailable ? "diagnosis unavailable" : result.diagnosis,
    confidence: unavailable ? null : result.confidence,
    sentText: shouldSend ? text : null,
    messageStatus: outcome.status,
  }, fleet.suppressed, now);

  // A timed-out run reports no cost though it may have spent: keep the whole reservation.
  if (!(unavailable && result.costUsd === 0)) {
    await attempt("spend settlement", () => deps.store.settleSpend(day, result.costUsd - reserved));
  }
  const saved = await attempt("memory save", () => deps.store.saveMemory(
    item.clerkUserId, result.memoryUpdate, result.sessionId, result.resumeCount, version ?? null,
  ));
  if (saved === false) console.warn("[guardian] memory save skipped: changed by a concurrent diagnosis");
}

/** Posts each fleet alert Slack never confirmed once more; suppression starts only after a confirmed post. Never throws. */
export async function retryFleetAlerts(deps: Pick<CaseDeps, "fleet" | "slack" | "now">): Promise<void> {
  const pending = await attempt("fleet alert claim", () => deps.fleet.claimUnposted(deps.now?.() ?? new Date())) ?? [];
  for (const alert of pending) {
    if (await postSlack(deps.slack, formatFleetAlert(alert.errorClass, alert.count)) === null) continue;
    await attempt("fleet alert update", () => deps.fleet.markPosted(alert.errorClass, alert.windowStart));
  }
}

/** Posts each due case report Slack did not take, until its give-up time; never re-diagnoses or messages. Never throws. */
export async function retrySlackCases(deps: Pick<CaseDeps, "cases" | "slack" | "now">, stop?: AbortSignal): Promise<void> {
  const now = deps.now?.() ?? new Date();
  let due: GuardianCase[];
  try {
    const expired = await deps.cases.expireSlackPosts(now);
    if (expired > 0) console.warn("[guardian] slack case posts given up:", expired);
    due = await deps.cases.claimDueSlackPosts(now, RETRY_BATCH);
  } catch (err: unknown) {
    console.error("[guardian] slack case retry sweep failed:", errorName(err));
    return;
  }
  // An unposted claim keeps its lease, so the next sweep after it lapses tries again.
  for (const row of due) {
    if (stop?.aborted || row.slack_report === null) continue;
    const ts = await postSlack(deps.slack, row.slack_report);
    if (ts === null) continue;
    await attempt("case slack update", () => deps.cases.update(row.id, {
      slack_ts: ts, slack_report: null, slack_retry_after: null, slack_give_up_at: null,
    }));
  }
}

/** Rebuilds a triage item for an unfinished case; the case already passed R17 and the severity gate when it was created. */
function caseItem(row: GuardianCase, deps: CaseDeps): TriageItem {
  const errorClass = row.error_class ?? row.rule_id;
  const source = errorClass.startsWith("stall:") ? "stall"
    : row.rule_id === "vps" || row.rule_id === "posthog" ? row.rule_id : "cloudrun";
  const signal: GuardianSignal = {
    source, trust: "server", severity: "error", clerkUserId: row.clerk_user_id, errorClass,
    at: new Date(row.created_at).toISOString(), evidence: [{ kind: "guardian_case", ref: row.id }],
  };
  return { key: row.dedup_key, clerkUserId: row.clerk_user_id, signal, signals: [...deps.recentSignals?.(row.clerk_user_id) ?? [], signal] };
}

/** The surface to retry on, or why a due retry must not be sent to this snapshot. */
function retryGate(row: GuardianCase, snapshot: GuardianToolUser, config: CaseDeps["config"]): { surface: Surface } | { blocked: string } {
  if (snapshot.muted) return { blocked: "muted" };
  const surface = surfaceOf(snapshot.journey.phase);
  if (surface === null) return { blocked: "phase_unknown" };
  // A case without a recorded surface takes the one its current phase implies.
  if (row.surface !== null && surface !== row.surface) return { blocked: "surface_changed" };
  if (!autosendOn(surface, config)) return { blocked: "autosend_off" };
  return { surface };
}

/**
 * One sweep of due message retries, at most one per case. Send gates are re-checked against the current snapshot
 * and flags (the case already met R17); a missing snapshot re-arms the retry instead of failing a gate. Cases are
 * claimed one at a time, right before each is handled, so an unfinished case's lease starts when its run does and a
 * slow run cannot let another worker take a case this sweep still plans to run. Stops claiming once `stop` aborts.
 * Never throws.
 */
export async function retryUndeliveredMessages(deps: CaseDeps, stop?: AbortSignal): Promise<void> {
  try {
    await deps.cases.expireRetries(deps.now?.() ?? new Date());
  } catch (err: unknown) {
    console.error("[guardian] message retry sweep failed:", errorName(err));
    return;
  }
  for (let claimed = 0; claimed < RETRY_BATCH && !stop?.aborted; claimed++) {
    const now = deps.now?.() ?? new Date();
    let row: GuardianCase | undefined;
    try {
      [row] = await deps.cases.claimDueRetries(now, 1);
    } catch (err: unknown) {
      console.error("[guardian] message retry sweep failed:", errorName(err));
      return;
    }
    if (!row) return;
    try {
      if (row.message_status === "pending") {
        // The claim re-leased it, so a failed or crashed re-run comes back until give_up_at.
        await handleCase(caseItem(row, deps), row, deps);
        continue;
      }
      const snapshot = deps.lookupUser?.(row.clerk_user_id);
      if (row.user_message !== null && !snapshot) {
        // No snapshot yet (e.g. after a restart): not a gate failure nor the retry. Re-arm, unless past give_up_at.
        const rearm = new Date(now.getTime() + SNAPSHOT_WAIT_MS);
        const expired = row.give_up_at !== null && rearm.getTime() > new Date(row.give_up_at).getTime();
        await deps.cases.update(row.id, expired ? { message_status: "retry_expired" } : { retry_after: rearm });
        continue;
      }
      const gate = row.user_message === null || !snapshot ? { blocked: "no_message" } : retryGate(row, snapshot, deps.config);
      if ("blocked" in gate || row.user_message === null) {
        const blocked = "blocked" in gate ? gate.blocked : "no_message";
        console.warn("[guardian] message retry abandoned:", blocked);
        await deps.cases.update(row.id, { message_status: "retry_abandoned" });
        if (row.slack_ts) await postSlack(deps.slack, `Retry of the user message abandoned: ${blocked}`, row.slack_ts);
        continue;
      }
      let status: string;
      try {
        status = await deps.platform.sendMessage({ clerkUserId: row.clerk_user_id, incidentId: row.id, text: row.user_message, surface: gate.surface });
      } catch (err: unknown) {
        console.error("[guardian] guardian message retry failed:", errorName(err));
        status = "platform_unavailable";
      }
      await deps.cases.update(row.id, { message_status: status });
      if (row.slack_ts) await postSlack(deps.slack, `Retried the user message: ${status}`, row.slack_ts);
    } catch (err: unknown) {
      console.error("[guardian] message retry failed:", errorName(err));
    }
  }
}
