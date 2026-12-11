import { GuardianJourneyPhaseSchema } from "@matrix-os/contracts/onboarding-guardian";
import type { GuardianStallRules, GuardianUsersPage } from "./platform-client.js";
import { PlatformClientError } from "./platform-client.js";
import type { GuardianSignal, SignalSink } from "./signals.js";

// Turns platform user snapshots into stall signals. `evaluateStalls` is pure;
// `runDetectorLoop` scans every active user each tick and re-checks a single
// user (from the last scan) whenever a signal about them arrives.

export type GuardianUser = GuardianUsersPage["users"][number];
export type StallRule = GuardianStallRules[number];

/** Rule row for a `ready` user who never had a successful first chat. */
export const READY_WITHOUT_CHAT = "ready_without_chat";

const TICK_MS = 30_000;
/** Safety bound on one scan: 2000 pages of up to 500 users. */
const MAX_PAGES_PER_TICK = 2000;
const MAX_TRACKED = 10_000;

function ruleNameFor(user: GuardianUser): string | null {
  const known = GuardianJourneyPhaseSchema.safeParse(user.journey.phase);
  if (!known.success) return null;
  const phase = known.data;
  if (phase !== "ready") return phase;
  // Only an explicit null means "no first chat yet"; an older platform omits the field.
  return user.firstChatOkAt === null ? READY_WITHOUT_CHAT : null;
}

/**
 * One server-trust stall signal per user whose current phase has lasted longer
 * than its rule. Ended or unparseable windows, unknown phases and phases
 * without a rule are skipped. Muted users are still detected so the team gets
 * a Slack case; case handling never sends to them.
 * The signal's `at` is when the threshold was crossed, so it is stable across scans.
 */
export function evaluateStalls(users: readonly GuardianUser[], rules: readonly StallRule[], now: Date): GuardianSignal[] {
  const limits = new Map(rules.map(rule => [rule.phase, rule.maxDurationSeconds]));
  const nowMs = now.getTime();
  const signals: GuardianSignal[] = [];
  for (const user of users) {
    if (user.windowEndsAt !== undefined) {
      const endsMs = Date.parse(user.windowEndsAt);
      if (Number.isNaN(endsMs) || endsMs <= nowMs) continue;
    }
    const ruleName = ruleNameFor(user);
    if (ruleName === null) continue;
    const maxSeconds = limits.get(ruleName);
    if (maxSeconds === undefined) continue;
    const enteredMs = Date.parse(user.phaseEnteredAt);
    if (Number.isNaN(enteredMs)) continue;
    const crossedMs = enteredMs + maxSeconds * 1000;
    if (nowMs <= crossedMs) continue;
    const signal: GuardianSignal = {
      source: "stall",
      trust: "server",
      clerkUserId: user.clerkUserId,
      errorClass: `stall:${ruleName}`,
      severity: "warning",
      phase: user.journey.phase,
      at: new Date(crossedMs).toISOString(),
      evidence: [{ kind: "stall_rule", ref: ruleName }],
    };
    if (user.handle) signal.handle = user.handle;
    signals.push(signal);
  }
  return signals;
}

export interface DetectorPlatform {
  listUsers(cursor: string | null): Promise<GuardianUsersPage>;
  stallRules(): Promise<GuardianStallRules>;
}

export interface DetectorLoopOptions {
  platform: DetectorPlatform;
  sink: SignalSink;
  now?: () => Date;
  intervalMs?: number;
  /** Start the interval and run a first scan right away (default true). */
  autoStart?: boolean;
}

export interface DetectorLoop {
  /** One full scan. Resolves immediately when a scan is already running. */
  tick(): Promise<void>;
  /** Re-evaluates only the signal's user, from the last scan; never calls the platform. */
  onSignal(signal: GuardianSignal): void;
  /** Lets a stall signal emitted earlier be emitted again, e.g. after the triage queue dropped it. */
  forget(signal: GuardianSignal): void;
  /** The user's snapshot from the last scan, if any. */
  user(clerkUserId: string): GuardianUser | undefined;
  stop(): void;
}

function errorLabel(err: unknown): string {
  if (err instanceof PlatformClientError) return err.message;
  return err instanceof Error ? err.name : "unknown";
}

/** Insertion-ordered map that evicts its oldest entry past `cap`. */
function setCapped<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function runDetectorLoop(options: DetectorLoopOptions): DetectorLoop {
  const now = options.now ?? (() => new Date());
  // Users from the last scan; replaced on each completed scan so departed users drop out.
  let snapshots = new Map<string, GuardianUser>();
  // Stalls already emitted, keyed by user, class and crossing time, so a stall is signalled once.
  const emitted = new Map<string, true>();
  let rules: StallRule[] = [];
  let inFlight = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const keyOf = (signal: GuardianSignal) => `${signal.clerkUserId}:${signal.errorClass}:${signal.at}`;

  function emit(users: readonly GuardianUser[]): void {
    for (const signal of evaluateStalls(users, rules, now())) {
      const key = keyOf(signal);
      if (emitted.has(key)) continue;
      setCapped(emitted, key, true, MAX_TRACKED);
      try {
        options.sink(signal);
      } catch (err: unknown) {
        // Not delivered, so the next scan offers it again.
        emitted.delete(key);
        console.error("[guardian] stall signal handler failed:", errorLabel(err));
      }
    }
  }

  async function scan(): Promise<void> {
    rules = await options.platform.stallRules();
    const seen = new Map<string, GuardianUser>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES_PER_TICK && !stopped; page += 1) {
      const result = await options.platform.listUsers(cursor);
      for (const user of result.users) {
        setCapped(snapshots, user.clerkUserId, user, MAX_TRACKED);
        setCapped(seen, user.clerkUserId, user, MAX_TRACKED);
      }
      emit(result.users);
      if (result.nextCursor === null) {
        snapshots = seen;
        return;
      }
      if (result.nextCursor === cursor) return;
      cursor = result.nextCursor;
    }
  }

  async function tick(): Promise<void> {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      await scan();
    } catch (err: unknown) {
      console.error("[guardian] stall scan failed:", errorLabel(err));
    } finally {
      inFlight = false;
    }
  }

  if (options.autoStart ?? true) {
    void tick();
    timer = setInterval(() => void tick(), options.intervalMs ?? TICK_MS);
    timer.unref();
  }

  return {
    tick,
    onSignal(signal) {
      if (stopped || signal.source === "stall") return;
      const snapshot = snapshots.get(signal.clerkUserId);
      if (snapshot) emit([snapshot]);
    },
    forget(signal) {
      if (signal.source === "stall") emitted.delete(keyOf(signal));
    },
    user: clerkUserId => snapshots.get(clerkUserId),
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
