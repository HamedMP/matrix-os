import { browserRunsClientFor, type BrowserRunsClient, type MatrixClient } from "@matrix-os/client";
import type { BrowserDecision, BrowserRun, BrowserRunStep } from "@matrix-os/contracts/browser-runs";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputersStore } from "@/platform/use-computers";
import { fixtureRuns, fixtureSteps } from "./fixtures";
import { actionErrorMessage, errorCode, isActive, type RunAction } from "./model";

/**
 * Agent browser runs on every computer (spec 2787 browser-use). One poller for the window: it runs
 * while at least one surface watches, reads `browser.runs.list` on each reachable computer every 3 s
 * while a run can still move (15 s otherwise), backs off per computer on failure, and sleeps while
 * the window is hidden. Writes replace local state only after the gateway confirms.
 */

const ACTIVE_MS = 3_000;
const IDLE_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;
const TIMEOUT_MS = 8_000;
const MAX_STEP_ENTRIES = 48;

export interface SlotRuns { runs: BrowserRun[]; status: "loading" | "ready" | "error"; failures: number }
export interface RunRef { run: BrowserRun; slot: string }

interface RunsState {
  bySlot: Record<string, SlotRuns>;
  /** `${slot}|${runId}` → steps, newest-touched last (bounded). */
  steps: Record<string, BrowserRunStep[]>;
  /** Runs with a write in flight. */
  busy: string[];
}

const FIXTURE = fixtureActive("figma");

function fixtureState(): RunsState {
  const bySlot: Record<string, SlotRuns> = {};
  for (const { run, slot } of fixtureRuns()) {
    const entry = (bySlot[slot] ??= { runs: [], status: "ready", failures: 0 });
    entry.runs.push(run);
  }
  return { bySlot, steps: {}, busy: [] };
}

export const useBrowserRuns = create<RunsState>(() => (FIXTURE ? fixtureState() : { bySlot: {}, steps: {}, busy: [] }));

/** The computers the poller reads: every inventory computer with a gateway (This Mac has none). */
function pollSlots(): string[] {
  const computers = useComputersStore.getState().computers;
  const slots = computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot);
  return slots.length ? slots : ["primary"];
}

const runsClients = new Map<string, BrowserRunsClient>();
export function runsClient(client: MatrixClient, slot: string): BrowserRunsClient {
  let runs = runsClients.get(slot);
  if (!runs) {
    runs = browserRunsClientFor(client.computer(slot));
    if (runsClients.size >= 32) runsClients.delete(runsClients.keys().next().value!);
    runsClients.set(slot, runs);
  }
  return runs;
}

async function loadSlot(client: MatrixClient, slot: string): Promise<void> {
  try {
    const result = await runsClient(client, slot).list({ limit: 50 }, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    useBrowserRuns.setState((state) => ({ bySlot: { ...state.bySlot, [slot]: { runs: result.runs, status: "ready", failures: 0 } } }));
  } catch (error: unknown) {
    console.warn("[browser-use] runs unavailable on a computer", errorCode(error));
    useBrowserRuns.setState((state) => {
      const previous = state.bySlot[slot];
      return { bySlot: { ...state.bySlot, [slot]: { runs: previous?.runs ?? [], status: previous?.runs.length ? "ready" : "error", failures: (previous?.failures ?? 0) + 1 } } };
    });
  }
}

let watchers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let pollClient: MatrixClient | null = null;

function nextDelay(): number {
  const { bySlot } = useBrowserRuns.getState();
  const entries = Object.values(bySlot);
  const active = entries.some((entry) => entry.runs.some(isActive));
  const failures = Math.max(0, ...entries.map((entry) => entry.failures));
  const base = active ? ACTIVE_MS : IDLE_MS;
  return Math.min(base * 2 ** Math.min(failures, 4), MAX_BACKOFF_MS);
}

async function tick(): Promise<void> {
  timer = null;
  if (!pollClient || watchers === 0) return;
  if (typeof document === "undefined" || document.visibilityState !== "hidden") {
    await Promise.all(pollSlots().map((slot) => loadSlot(pollClient!, slot)));
  }
  if (watchers > 0 && !timer) timer = setTimeout(() => void tick(), nextDelay());
}

/** Reload now (after a write, or on ⌘⇧R reconnect). */
export function refreshRuns(): void {
  if (FIXTURE || !pollClient) return;
  if (timer) clearTimeout(timer);
  timer = null;
  void tick();
}

/** Keeps runs fresh while the calling surface is mounted. */
export function useRunsFeed(): void {
  const client = useClient();
  useEffect(() => {
    if (FIXTURE) return undefined;
    pollClient = client;
    watchers += 1;
    if (watchers === 1) refreshRuns();
    const onVisible = () => { if (document.visibilityState === "visible") refreshRuns(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("studio:reconnect", refreshRuns);
    return () => {
      watchers -= 1;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("studio:reconnect", refreshRuns);
      if (watchers === 0 && timer) { clearTimeout(timer); timer = null; }
    };
  }, [client]);
}

/** Every run on every computer, newest first. */
export function useAllRuns(): { runs: RunRef[]; status: "loading" | "ready" | "error" } {
  useRunsFeed();
  const bySlot = useBrowserRuns((state) => state.bySlot);
  return useMemo(() => {
    const entries = Object.entries(bySlot);
    const runs = entries.flatMap(([slot, entry]) => entry.runs.map((run) => ({ run, slot })));
    runs.sort((a, b) => Date.parse(b.run.startedAt) - Date.parse(a.run.startedAt));
    const status = entries.length === 0 ? "loading" : entries.every(([, entry]) => entry.status === "error") ? "error" : "ready";
    return { runs, status };
  }, [bySlot]);
}

/** One run by id (any computer). */
export function useRun(slot: string | null, runId: string | null): RunRef | null {
  useRunsFeed();
  const run = useBrowserRuns((state) => {
    if (!runId) return null;
    if (slot) return state.bySlot[slot]?.runs.find((candidate) => candidate.runId === runId) ?? null;
    for (const entry of Object.values(state.bySlot)) {
      const hit = entry.runs.find((candidate) => candidate.runId === runId);
      if (hit) return hit;
    }
    return null;
  });
  const owner = useBrowserRuns((state) => {
    if (!runId) return null;
    if (slot) return slot;
    return Object.entries(state.bySlot).find(([, entry]) => entry.runs.some((candidate) => candidate.runId === runId))?.[0] ?? null;
  });
  return run && owner ? { run, slot: owner } : null;
}

const stepKey = (slot: string, runId: string) => `${slot}|${runId}`;
const EMPTY_STEPS: BrowserRunStep[] = [];

/** A run's steps (oldest first), re-read every 2 s while the run can move. */
export function useRunSteps(ref: RunRef | null): BrowserRunStep[] {
  const client = useClient();
  const key = ref ? stepKey(ref.slot, ref.run.runId) : null;
  const steps = useBrowserRuns((state) => (key ? state.steps[key] ?? EMPTY_STEPS : EMPTY_STEPS));
  const slot = ref?.slot ?? null;
  const runId = ref?.run.runId ?? null;
  const moving = ref ? isActive(ref.run) : false;
  const stepCount = ref?.run.stepCount ?? 0;
  useEffect(() => {
    if (!slot || !runId) return undefined;
    if (FIXTURE) {
      putSteps(stepKey(slot, runId), fixtureSteps(runId));
      return undefined;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const all: BrowserRunStep[] = [];
        let cursor: string | undefined;
        // Bounded: a run has at most 500 steps, 100 per page.
        for (let page = 0; page < 5; page += 1) {
          const result = await runsClient(client, slot).steps({ runId, ...(cursor ? { cursor } : {}) }, { signal: AbortSignal.timeout(TIMEOUT_MS) });
          all.push(...result.steps);
          if (!result.nextCursor) break;
          cursor = result.nextCursor;
        }
        if (!cancelled) putSteps(stepKey(slot, runId), all);
      } catch (error: unknown) {
        console.warn("[browser-use] steps unavailable", errorCode(error));
      }
    };
    void load();
    const interval = moving ? setInterval(() => void load(), 2_000) : null;
    return () => { cancelled = true; if (interval) clearInterval(interval); };
  }, [client, slot, runId, moving, stepCount]);
  return steps;
}

function putSteps(key: string, steps: BrowserRunStep[]): void {
  useBrowserRuns.setState((state) => {
    const next = { ...state.steps };
    delete next[key];
    next[key] = steps;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_STEP_ENTRIES))) delete next[old];
    return { steps: next };
  });
}

function replaceRun(slot: string, run: BrowserRun): void {
  useBrowserRuns.setState((state) => {
    const entry = state.bySlot[slot];
    if (!entry) return state;
    return { bySlot: { ...state.bySlot, [slot]: { ...entry, runs: entry.runs.map((candidate) => (candidate.runId === run.runId ? run : candidate)) } } };
  });
}

function setBusy(runId: string, on: boolean): void {
  useBrowserRuns.setState((state) => ({ busy: on ? [...state.busy.filter((id) => id !== runId), runId] : state.busy.filter((id) => id !== runId) }));
}

export function useRunBusy(runId: string | null): boolean {
  return useBrowserRuns((state) => (runId ? state.busy.includes(runId) : false));
}

async function perform(ref: RunRef, action: RunAction | "decide", write: () => Promise<BrowserRun | unknown>): Promise<boolean> {
  if (useBrowserRuns.getState().busy.includes(ref.run.runId)) return false;
  if (FIXTURE) { notify({ tone: "info", title: "Design fixture", body: "Actions run on a real session." }); return false; }
  setBusy(ref.run.runId, true);
  try {
    const result = await write();
    if (result && typeof result === "object" && "runId" in result && "revision" in result) replaceRun(ref.slot, result as BrowserRun);
    return true;
  } catch (error: unknown) {
    const code = errorCode(error);
    console.warn("[browser-use] run write failed", action, code);
    notify({ tone: "warning", title: actionErrorMessage(action, code) });
    return false;
  } finally {
    setBusy(ref.run.runId, false);
    refreshRuns();
  }
}

/** Stop, take control, hand back, allow / not now (first use) and skip (a hand-off): revision-checked writes. */
export function runWrite(client: MatrixClient, ref: RunRef, action: RunAction): Promise<boolean> {
  const runs = runsClient(client, ref.slot);
  const control = { runId: ref.run.runId, baseRevision: ref.run.revision };
  switch (action) {
    case "stop": return perform(ref, action, () => runs.stop(control));
    case "take_control": return perform(ref, action, () => runs.takeControl(control));
    case "hand_back": return perform(ref, action, () => runs.handBack(control));
    case "skip": return decide(client, ref, "not_now");
    case "allow":
    case "not_now":
      return perform(ref, action, () => runs.agentAccess.get({ computerId: ref.run.computerId }).then((access) => runs.agentAccess.set({
        computerId: ref.run.computerId, state: action === "allow" ? "allowed" : "denied", mode: access.mode, baseRevision: access.revision,
      })));
    default: return Promise.resolve(false);
  }
}

/** Answers the approval on screen (its id is the one the owner saw, never re-read). */
export function decide(client: MatrixClient, ref: RunRef, decision: BrowserDecision): Promise<boolean> {
  const approvalId = ref.run.approval?.approvalId;
  if (!approvalId) return Promise.resolve(false);
  return perform(ref, "decide", () => runsClient(client, ref.slot).decide({ runId: ref.run.runId, approvalId, decision, via: "studio" }));
}
