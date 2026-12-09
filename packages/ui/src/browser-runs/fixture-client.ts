import type { BrowserRunsClient } from "@matrix-os/client";
import {
  ACTIVE_BROWSER_RUN_STATES, BrowserRunsListRequestSchema, type BrowserAgentAccess, type BrowserRun, type BrowserRunStep,
} from "@matrix-os/contracts/browser-runs";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";

/** A revision mismatch, as the gateway answers `stale_approval` / a conflict. */
export class BrowserRunsFixtureConflict extends Error {
  constructor() {
    super("conflict");
    this.name = "BrowserRunsFixtureConflict";
  }
}

function seedRuns(now: () => Date): BrowserRun[] {
  const base = { windowId: "w1", url: null, lastStep: null, queue: null, approval: null, reason: null, result: null, revision: 1, endedAt: null };
  return [
    {
      ...base, runId: "run-flights", computerId: "computer:primary", computerName: "Main computer",
      actor: { kind: "chat_agent", chatId: "chat-flights", turnId: "turn-1", harness: "codex" }, actorLabel: "codex",
      state: "browsing", phase: "agent", title: "Browsing united.com", url: "https://united.com/en/us/fsr/choose-flights",
      lastStep: "Step 6 · click “Select” on United 1528", stepCount: 6, startedAt: minutesAgo(now, 1),
    },
    {
      ...base, runId: "run-expenses", computerId: "computer:primary", computerName: "Main computer",
      actor: { kind: "rabbit", rabbitId: "pixel", routineId: "expenses" }, actorLabel: "Pixel",
      state: "waiting_approval", phase: "paused", title: "Filing expenses on concur.com", url: "https://concur.com/expenses", lastStep: "Fill report", stepCount: 9,
      approval: { approvalId: "apr-1", riskClass: "submit", title: "Pixel wants to submit a form", why: "Your November report is complete.", origin: "concur.com", expiresAt: minutesAgo(now, -5) },
      startedAt: minutesAgo(now, 4),
    },
    {
      ...base, runId: "run-queued", computerId: "computer:build-server", computerName: "build-server",
      actor: { kind: "swarm_child", nodeId: "ws9-d2", parentNodeId: "ws9" }, actorLabel: "ws9-d2", windowId: null,
      state: "queued", phase: "idle", title: "Check preview deploy", stepCount: 0,
      queue: { position: 1, busyWindows: 2, totalWindows: 2 }, startedAt: minutesAgo(now, 2),
    },
    {
      ...base, runId: "run-done", computerId: "computer:primary", computerName: "Main computer",
      actor: { kind: "chat_agent", chatId: "chat-research", turnId: "turn-2", harness: "claude" }, actorLabel: "claude",
      state: "done", phase: "idle", title: "Read the OSC 8 spec", url: "https://gist.github.com/osc8", stepCount: 4,
      result: { summary: "Hyperlinks need ESC ] 8 ;; with a closing sequence.", url: "https://gist.github.com/osc8" },
      startedAt: minutesAgo(now, 30), endedAt: minutesAgo(now, 28),
    },
  ];
}

function seedSteps(now: () => Date): BrowserRunStep[] {
  const rows: Array<[string, string, number | null]> = [
    ["Opened", "united.com", 900], ["Type", "“SFO” → From", 200], ["Type", "“JFK” → To", 200], ["Click", "“Find flights”", 1400], ["Click", "Filter · Nonstop", 600], ["Click", "“Select” · United 1528", null],
  ];
  return rows.map(([verb, targetLabel, durationMs], index) => ({
    runId: "run-flights", seq: index + 1, verb, targetLabel, state: index === rows.length - 1 ? "running" : "done",
    riskClass: null, decisionRef: null, thumbRef: null, durationMs, at: minutesAgo(now, 1),
  }));
}

/**
 * In-memory `BrowserRunsClient` for the skeleton (flag `browser_agent_runs`). Writes follow the run state
 * machine and are revision-checked like the gateway's, so the UI's optimistic paths are exercised.
 */
export function createBrowserRunsFixtureClient(options: FixtureOptions = {}): BrowserRunsClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  const runs = new Map<string, BrowserRun>(empty ? [] : seedRuns(now).map((run) => [run.runId, run]));
  const steps = empty ? [] : seedSteps(now);
  const access = new Map<string, BrowserAgentAccess>();
  const accessFor = (computerId: string): BrowserAgentAccess => access.get(computerId) ?? {
    computerId, state: empty ? "unset" : "allowed", mode: "risky", windowsInUse: empty ? 0 : 2, windowCap: 2,
    signedInSites: empty ? [] : ["united.com", "concur.com"], revision: 0,
  };

  const mustGet = (runId: string): BrowserRun => {
    const run = runs.get(runId);
    if (!run) throw new Error("not_found");
    return run;
  };
  const write = (runId: string, baseRevision: number, patch: (run: BrowserRun) => Partial<BrowserRun>): BrowserRun => {
    const run = mustGet(runId);
    if (run.revision !== baseRevision) throw new BrowserRunsFixtureConflict();
    const next = { ...run, ...patch(run), revision: run.revision + 1 };
    runs.set(runId, next);
    return next;
  };

  return {
    list: (input, _options) => fixtureCall(options, () => {
      const query = BrowserRunsListRequestSchema.parse(input);
      const matching = [...runs.values()].filter((run) => (!query.computerId || run.computerId === query.computerId)
        && (!query.state || run.state === query.state)
        && (!query.chatId || (run.actor.kind !== "swarm_child" && run.actor.chatId === query.chatId)));
      return { runs: matching.slice(0, query.limit), nextCursor: null };
    }, _options?.signal),
    get: ({ runId }, call) => fixtureCall(options, () => mustGet(runId), call?.signal),
    steps: ({ runId }, call) => fixtureCall(options, () => ({ steps: steps.filter((step) => step.runId === runId), nextCursor: null }), call?.signal),
    stop: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (!ACTIVE_BROWSER_RUN_STATES.includes(run.state)) throw new Error("invalid_action");
      return { state: "stopped", phase: "idle", reason: "Stopped by you", approval: null, endedAt: now().toISOString() };
    }), call?.signal),
    takeControl: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (!["browsing", "waiting_approval", "handoff"].includes(run.state)) throw new Error("invalid_action");
      return { state: "owner_control", phase: "human" };
    }), call?.signal),
    handBack: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (run.state !== "owner_control") throw new Error("invalid_action");
      return { state: "browsing", phase: "agent", approval: null };
    }), call?.signal),
    decide: ({ runId, approvalId, decision }, call) => fixtureCall(options, () => {
      const run = mustGet(runId);
      if (run.approval?.approvalId !== approvalId) throw new Error("stale_approval");
      return write(runId, run.revision, () => (decision === "cancel"
        ? { state: "stopped", phase: "idle", approval: null, reason: "Stopped by you", endedAt: now().toISOString() }
        : { state: "browsing", phase: "agent", approval: null, lastStep: decision === "not_now" ? "Skipped the risky step" : run.lastStep }));
    }, call?.signal),
    agentAccess: {
      get: ({ computerId }, call) => fixtureCall(options, () => accessFor(computerId), call?.signal),
      set: ({ computerId, state, mode, baseRevision }, call) => fixtureCall(options, () => {
        const current = accessFor(computerId);
        if (current.revision !== baseRevision) throw new BrowserRunsFixtureConflict();
        const next = { ...current, state, mode, revision: current.revision + 1 };
        access.set(computerId, next);
        return next;
      }, call?.signal),
    },
  };
}
