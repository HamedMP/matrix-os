import type { TerminalRef } from '@matrix-os/contracts';
import type { HarnessId, MilestoneReport } from '@matrix-os/contracts/growth';
import type { TerminalEventFrame, TerminalEventHub, TerminalEventSubscription, TerminalTabFacts } from '../terminal-agent/events.js';
import type { TerminalAgentStatus } from '../terminal-agent/verbs.js';
import { harnessFromTabName } from './harness-identity.js';

/**
 * Activation detector (spec 2793 R-ACT-1, R-ACT-2). A terminal turn is a
 * completed task only when all four hold:
 *   1. a user prompt in the session: text sent by a terminal verb or typed by a
 *      person, after the previous turn ended and no later than 5 s into this one;
 *   2. an observed `working` state of at least 15 s;
 *   3. followed by `done` or `idle` (never `error` or `blocked`);
 *   4. no user interrupt: keystrokes while working that end in `idle` are an
 *      interrupt; ending in `done` is a completion.
 * A turn already running when the detector first saw the tab is unobserved and
 * never counts. Evidence comes only from TerminalEventHub frames and the
 * existing send/input records; the detector never polls the runtime.
 *
 * Bounded: at most 1,024 tabs (least recently changed evicted) and a 6 h TTL.
 */
export const ACTIVATION_MIN_WORKING_MS = 15_000;
export const ACTIVATION_PROMPT_LEAD_MS = 5_000;
export const DETECTOR_MAX_TABS = 1_024;
export const DETECTOR_TAB_TTL_MS = 6 * 3_600_000;
const KEEPALIVE_MS = 20_000;

interface TabState {
  status: TerminalAgentStatus | null;
  /** Set only when the detector saw this turn start. */
  workingSince?: number;
  /** A prompt was already on record when this turn started (later keystrokes overwrite the record). */
  promptedAtStart?: boolean;
  /** When the previous turn ended (or the tab was first seen). */
  turnFloor: number;
  turns: number;
  startedReported: boolean;
  harness: HarnessId;
  touchedAt: number;
}

export interface PromptEvidence {
  /** When text was last sent into the tab by a terminal verb. */
  sentAt(ref: TerminalRef): number | undefined;
  /** When a person last typed into the tab. */
  lastInputAt(ref: TerminalRef): number | undefined;
}

export interface ActivationDetectorOptions {
  report: (report: MilestoneReport, tab: TerminalRef) => void;
  /** R-ACT-6: called at most once per UTC day when the owner's terminals change. */
  onActiveDay?: (day: string) => void;
  evidence: PromptEvidence;
  now?: () => number;
  harnessFor?: (tabName: string | undefined) => HarnessId;
}

export interface ActivationDetector {
  /** Feeds one hub frame; exposed so the rule is testable as a table. */
  handle(frame: TerminalEventFrame): void;
  size(): number;
}

const key = (ref: TerminalRef) => `${ref.workspaceId}:${ref.tabId}`;

/** `[A-Za-z0-9_-]{1,64}`: a short hash-free run reference built from ids the runtime issued. */
export function runRefFor(ref: TerminalRef, turn: number): string {
  const clean = `${ref.workspaceId}_${ref.tabId}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const suffix = `-t${turn}`;
  return `${clean.slice(-(64 - suffix.length))}${suffix}`;
}

export function createActivationDetector(options: ActivationDetectorOptions): ActivationDetector {
  const now = options.now ?? Date.now;
  const harnessFor = options.harnessFor ?? harnessFromTabName;
  const tabs = new Map<string, TabState>();
  const names = new Map<string, string>();

  function remember(id: string, state: TabState): void {
    tabs.delete(id);
    tabs.set(id, state);
    const cutoff = now() - DETECTOR_TAB_TTL_MS;
    for (const [oldId, old] of tabs) {
      if (tabs.size <= DETECTOR_MAX_TABS && old.touchedAt >= cutoff) break;
      tabs.delete(oldId);
      names.delete(oldId);
    }
  }

  function seed(tab: TerminalTabFacts): void {
    const id = key(tab.ref);
    names.set(id, tab.name);
    const existing = tabs.get(id);
    if (existing && existing.status === (tab.agentStatus ?? null)) {
      existing.touchedAt = now();
      return;
    }
    // A status we did not see change is an unobserved turn: it never counts.
    remember(id, {
      status: tab.agentStatus ?? null, turnFloor: now(), turns: existing?.turns ?? 0,
      startedReported: existing?.startedReported ?? false, harness: harnessFor(tab.name), touchedAt: now(),
    });
  }

  function hadPrompt(ref: TerminalRef, state: TabState): boolean {
    const latest = Math.max(options.evidence.sentAt(ref) ?? -Infinity, options.evidence.lastInputAt(ref) ?? -Infinity);
    return state.workingSince !== undefined && latest >= state.turnFloor && latest <= state.workingSince + ACTIVATION_PROMPT_LEAD_MS;
  }

  function typedWhileWorking(ref: TerminalRef, state: TabState): boolean {
    const typed = options.evidence.lastInputAt(ref);
    return typed !== undefined && state.workingSince !== undefined && typed > state.workingSince + ACTIVATION_PROMPT_LEAD_MS;
  }

  function onStatus(ref: TerminalRef, status: TerminalAgentStatus | null): void {
    const id = key(ref);
    const at = now();
    const state = tabs.get(id) ?? {
      status: null, turnFloor: at, turns: 0, startedReported: false, harness: harnessFor(names.get(id)), touchedAt: at,
    };
    const previous = state.status;
    state.status = status;
    state.touchedAt = at;
    if (status === 'working' && previous !== 'working') {
      state.workingSince = at;
      state.promptedAtStart = hadPrompt(ref, state);
      state.turns += 1;
      if (!state.startedReported) {
        state.startedReported = true;
        options.report({ milestone: 'agent_started', runRef: runRefFor(ref, state.turns), harness: state.harness, occurredAt: new Date(at).toISOString() }, ref);
      }
    } else if (previous === 'working' && status !== 'working') {
      const since = state.workingSince;
      const completed = since !== undefined
        && (status === 'done' || status === 'idle')
        && at - since >= ACTIVATION_MIN_WORKING_MS
        && (state.promptedAtStart === true || hadPrompt(ref, state))
        && !(status === 'idle' && typedWhileWorking(ref, state));
      if (completed) {
        options.report({
          milestone: 'agent_task_completed', runRef: runRefFor(ref, state.turns), harness: state.harness,
          occurredAt: new Date(at).toISOString(), durationSeconds: Math.round((at - since!) / 1000),
        }, ref);
      }
      state.workingSince = undefined;
      state.promptedAtStart = undefined;
      state.turnFloor = at;
    }
    remember(id, state);
  }

  let activeDay = '';
  function noteActivity(): void {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (day === activeDay) return;
    activeDay = day;
    options.onActiveDay?.(day);
  }

  return {
    handle(frame) {
      if (frame.type === 'event' && frame.event.kind !== 'removed') noteActivity();
      if (frame.type === 'snapshot') {
        for (const tab of frame.tabs) seed(tab);
        return;
      }
      if (frame.type !== 'event') return;
      const event = frame.event;
      if (event.kind === 'created') seed(event.tab);
      else if (event.kind === 'title') {
        const state = tabs.get(key(event.ref));
        if (state) {
          names.set(key(event.ref), event.name);
          state.harness = harnessFor(event.name);
        }
      }
      else if (event.kind === 'status') onStatus(event.ref, event.status);
      else if (event.kind === 'removed' || event.kind === 'finished') {
        tabs.delete(key(event.ref));
        names.delete(key(event.ref));
      }
    },
    size: () => tabs.size,
  };
}

/** Subscribes the detector to the hub with a keep-alive; returns the unsubscribe for the shutdown path. */
export function attachActivationDetector(hub: TerminalEventHub, detector: ActivationDetector, log: (message: string) => void = console.warn): () => void {
  let subscription: TerminalEventSubscription | undefined;
  let closed = false;
  const connect = () => {
    subscription = hub.subscribe({
      send(frame) {
        try { detector.handle(frame); } catch (error: unknown) {
          log(`[growth] activation detector failed: ${error instanceof Error ? error.name : 'unknown'}`);
        }
      },
      // The hub closes us on shutdown or when we fall behind; reconnect unless we are stopping.
      close() { if (!closed) setTimeout(() => { if (!closed) connect(); }, 1_000).unref?.(); },
    });
  };
  connect();
  const keepalive = setInterval(() => subscription?.touch(), KEEPALIVE_MS);
  keepalive.unref?.();
  return () => {
    closed = true;
    clearInterval(keepalive);
    subscription?.close();
  };
}
