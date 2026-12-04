import { GuardianHandleSchema, GuardianJourneyPhaseSchema } from "@matrix-os/contracts/onboarding-guardian";

/**
 * Who vouches for a signal. `server`: observed by Matrix infrastructure (Cloud
 * Run logs, platform incidents, stall detection). `client`: reported by a
 * browser or app (PostHog), whose distinct_id anyone can forge for any user,
 * so a client-only signal must never trigger a user message on its own.
 */
export type SignalTrust = "server" | "client";

/**
 * How bad the observation is. Only `warning` and `error` can start triage;
 * `info` (e.g. a `journey.phase` transition) is context for a case and a cue
 * to re-check the user's stall rules, never a case by itself.
 */
export type SignalSeverity = "info" | "warning" | "error";

/** One observation about one user, from any input path. Carries no raw log or event text. */
export interface GuardianSignal {
  source: "cloudrun" | "posthog" | "vps" | "stall";
  trust: SignalTrust;
  clerkUserId: string;
  handle?: string;
  errorClass: string;
  severity: SignalSeverity;
  phase?: string;
  at: string;
  evidence: { kind: string; ref: string }[];
}

export type SignalSink = (signal: GuardianSignal) => void;

/** True when at least one signal was observed server-side. */
export function hasServerSignal(signals: readonly GuardianSignal[]): boolean {
  return signals.some(signal => signal.trust === "server");
}

/**
 * True when the signal may start triage on its own (C1): observed server-side
 * at warning or error severity. Stall signals and VPS incidents qualify.
 */
export function isTriageSignal(signal: GuardianSignal): boolean {
  return signal.trust === "server" && (signal.severity === "warning" || signal.severity === "error");
}

/** True when at least one signal may start triage. */
export function hasTriageSignal(signals: readonly GuardianSignal[]): boolean {
  return signals.some(isTriageSignal);
}

const ERROR_CLASS_MAX = 80;

/** Lowercase `[a-z0-9_.:-]` slug of at most 80 characters, starting with a letter or digit. */
export function sanitizeErrorClass(raw: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9_.:-]/g, "_").replace(/^[^a-z0-9]+/, "").slice(0, ERROR_CLASS_MAX);
  return slug || "unknown";
}

/** `event` or `event:code`, sanitized. */
export function errorClassOf(event: string, code?: string): string {
  return sanitizeErrorClass(code ? `${event}:${code}` : event);
}

export function safeHandle(value: unknown): string | undefined {
  const parsed = GuardianHandleSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function safePhase(value: unknown): string | undefined {
  const parsed = GuardianJourneyPhaseSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** An ISO timestamp from the input when it parses, otherwise the fallback. */
export function safeTimestamp(value: unknown, fallback: Date): string {
  if (typeof value === "string" && value.length <= 64) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return fallback.toISOString();
}

export interface SignalBuffer {
  add(signal: GuardianSignal): void;
  getRecentSignals(clerkUserId: string): GuardianSignal[];
  size(): number;
}

/**
 * Recent signals per user. Bounded to `maxUsers` users (least recently written
 * user evicted first) and `perUser` signals each (oldest dropped first).
 * Reads do not refresh recency, so a sweep over every user cannot pin them all.
 */
export function createSignalBuffer(options: { maxUsers?: number; perUser?: number } = {}): SignalBuffer {
  const maxUsers = options.maxUsers ?? 10_000;
  const perUser = options.perUser ?? 50;
  const users = new Map<string, GuardianSignal[]>();
  return {
    add(signal) {
      const list = users.get(signal.clerkUserId) ?? [];
      users.delete(signal.clerkUserId);
      list.push(signal);
      if (list.length > perUser) list.splice(0, list.length - perUser);
      users.set(signal.clerkUserId, list);
      while (users.size > maxUsers) {
        const oldest = users.keys().next().value;
        if (oldest === undefined) break;
        users.delete(oldest);
      }
    },
    getRecentSignals(clerkUserId) {
      return [...(users.get(clerkUserId) ?? [])];
    },
    size() {
      return users.size;
    },
  };
}
