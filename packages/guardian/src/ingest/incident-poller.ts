import type { GuardianIncidentRecord } from "@matrix-os/contracts/onboarding-guardian";
import type { GuardianIncidentsPage } from "../platform-client.js";
import { PlatformClientError } from "../platform-client.js";
import { safeTimestamp, sanitizeErrorClass, type GuardianSignal, type SignalSink } from "../signals.js";

// Polls the platform for VPS (and stall) incidents. The cursor lives only in
// memory. After a (re)start the poller first drains the whole backlog and
// emits only incidents received within CATCH_UP_WINDOW_MS before it started,
// so a restart neither replays old incidents nor loses ones that arrived
// while it was down for a moment. After that catch-up, every incident is emitted.
// The cursor moves before triage saves a case, so triage hands back incidents
// it dropped (`redeliver`) and each tick re-offers them first, bounded in
// count and attempts; case dedup keys make re-offers idempotent.

const CATCH_UP_WINDOW_MS = 5 * 60_000;
const MAX_PAGES_PER_TICK = 50;
const MAX_REDELIVERIES = 1000;
const MAX_REDELIVERY_ATTEMPTS = 20;

export interface IncidentSource {
  incidentsAfter(cursor: string | null): Promise<GuardianIncidentsPage>;
}

export interface IncidentPoller {
  /** One poll. Resolves immediately when a previous poll is still running. */
  tick(): Promise<void>;
  stop(): void;
  cursor(): string | null;
  /** Keeps a dropped incident signal for the next tick. Ignores signals that did not come from an incident. */
  redeliver(signal: GuardianSignal): void;
  pendingRedeliveries(): number;
}

export interface IncidentPollerOptions {
  now?: () => Date;
  /** Start the interval and run a first poll right away (default true). */
  autoStart?: boolean;
}

function errorLabel(err: unknown): string {
  if (err instanceof PlatformClientError) return err.message;
  return err instanceof Error ? err.name : "unknown";
}

export function incidentToSignal(incident: GuardianIncidentRecord): GuardianSignal | null {
  if (incident.source !== "vps" && incident.source !== "stall") return null;
  const signal: GuardianSignal = {
    source: incident.source,
    trust: "server",
    clerkUserId: incident.clerkUserId,
    errorClass: sanitizeErrorClass(incident.errorClass),
    // VPS incidents and stalls are failures by definition, so both may start triage.
    severity: "warning",
    at: safeTimestamp(incident.payload.at, new Date(incident.receivedAt)),
    evidence: [{ kind: "guardian_incident", ref: incident.id }],
  };
  if (incident.handle) signal.handle = incident.handle;
  if (incident.phase) signal.phase = incident.phase;
  return signal;
}

export function startIncidentPoller(
  client: IncidentSource,
  onSignal: SignalSink,
  intervalMs = 5000,
  options: IncidentPollerOptions = {},
): IncidentPoller {
  const now = options.now ?? (() => new Date());
  const catchUpFrom = now().getTime() - CATCH_UP_WINDOW_MS;
  let cursor: string | null = null;
  let caughtUp = false;
  let inFlight = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  // Keyed by incident id, oldest first; an entry outlives its replay so repeat drops are counted.
  const redeliveries = new Map<string, { signal: GuardianSignal; count: number; due: boolean }>();

  function redeliver(signal: GuardianSignal): void {
    const ref = signal.evidence.find(item => item.kind === "guardian_incident")?.ref;
    if (stopped || !ref || (signal.source !== "vps" && signal.source !== "stall")) return;
    const count = (redeliveries.get(ref)?.count ?? 0) + 1;
    redeliveries.delete(ref);
    redeliveries.set(ref, { signal, count, due: count <= MAX_REDELIVERY_ATTEMPTS });
    if (count > MAX_REDELIVERY_ATTEMPTS) console.warn("[guardian] incident dropped too often, giving up on it");
    const oldest = redeliveries.keys().next().value;
    if (redeliveries.size > MAX_REDELIVERIES && oldest !== undefined) {
      if (redeliveries.get(oldest)?.due) console.warn("[guardian] incident redelivery set full, evicted the oldest");
      redeliveries.delete(oldest);
    }
  }

  function offer(signal: GuardianSignal): void {
    try {
      onSignal(signal);
    } catch (err: unknown) {
      console.error("[guardian] incident signal handler failed:", errorLabel(err));
    }
  }

  function emit(incident: GuardianIncidentRecord): void {
    if (!caughtUp && Date.parse(incident.receivedAt) < catchUpFrom) return;
    const signal = incidentToSignal(incident);
    if (signal) offer(signal);
  }

  // Snapshot first: an item dropped again while re-offering waits for the next tick.
  function replay(): void {
    const due = [...redeliveries.values()].filter(entry => entry.due);
    for (const entry of due) entry.due = false;
    for (const entry of due) offer(entry.signal);
  }

  async function poll(): Promise<void> {
    for (let page = 0; page < MAX_PAGES_PER_TICK && !stopped; page += 1) {
      const result = await client.incidentsAfter(cursor);
      for (const incident of result.incidents) emit(incident);
      cursor = result.nextCursor ?? cursor;
      if (result.incidents.length === 0) {
        caughtUp = true;
        return;
      }
    }
  }

  async function tick(): Promise<void> {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      replay();
      await poll();
    } catch (err: unknown) {
      // The cursor only moves past pages that were fully emitted; retry next tick.
      console.error("[guardian] incident poll failed:", errorLabel(err));
    } finally {
      inFlight = false;
    }
  }

  if (options.autoStart ?? true) {
    void tick();
    timer = setInterval(() => void tick(), intervalMs);
    timer.unref();
  }

  return {
    tick,
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    cursor: () => cursor,
    redeliver,
    pendingRedeliveries: () => [...redeliveries.values()].filter(entry => entry.due).length,
  };
}
