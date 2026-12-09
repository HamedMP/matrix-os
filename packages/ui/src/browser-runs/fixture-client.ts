import type { BrowserRunsClient } from "@matrix-os/client";
import {
  ACTIVE_BROWSER_RUN_STATES, BrowserRunsListRequestSchema, NO_CHAT_GRANT_RISK_CLASSES, type BrowserAgentAccess, type BrowserPreapprovalGroup,
  type BrowserRiskClass, type BrowserRun,
} from "@matrix-os/contracts/browser-runs";
import { fixtureCall, type FixtureOptions } from "../studio-section/fixture.js";
import { seedAccess, seedPreapprovals, seedRuns, seedSteps } from "./fixture-seed.js";

/** A revision mismatch, as the gateway answers `stale_approval` / a conflict. */
export class BrowserRunsFixtureConflict extends Error {
  constructor() {
    super("conflict");
    this.name = "BrowserRunsFixtureConflict";
  }
}

/**
 * In-memory `BrowserRunsClient` for the skeleton and tests (flag `browser_agent_runs`). Writes follow the
 * run state machine and are revision-checked like the gateway's, so the UI's optimistic paths are exercised.
 */
export function createBrowserRunsFixtureClient(options: FixtureOptions = {}): BrowserRunsClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  const runs = new Map<string, BrowserRun>(empty ? [] : seedRuns(now).map((run) => [run.runId, run]));
  const steps = empty ? [] : seedSteps(now);
  const access = new Map<string, BrowserAgentAccess>(empty ? [] : seedAccess().map((row) => [row.computerId, row]));
  let groups: BrowserPreapprovalGroup[] = empty ? [] : seedPreapprovals(now);
  const accessFor = (computerId: string): BrowserAgentAccess => access.get(computerId) ?? {
    computerId, state: "unset", mode: "risky", windowsInUse: 0, windowCap: 2, signedInSites: [], revision: 0,
  };
  const listAccess = () => {
    const computers = [...access.values()];
    return { computers, mode: computers.some((row) => row.mode === "every_action") ? "every_action" as const : "risky" as const };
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
  /** Answering first use moves that computer's waiting runs on, as the gateway does. */
  const settleFirstUse = (computerId: string, allowed: boolean) => {
    for (const run of runs.values()) {
      if (run.computerId !== computerId || run.state !== "first_use") continue;
      runs.set(run.runId, allowed
        ? { ...run, state: "browsing", phase: "agent", revision: run.revision + 1 }
        : { ...run, state: "stopped", phase: "idle", reason: "Not allowed on this computer", endedAt: now().toISOString(), revision: run.revision + 1 });
    }
  };

  return {
    list: (input, call) => fixtureCall(options, () => {
      const query = BrowserRunsListRequestSchema.parse(input);
      const matching = [...runs.values()].filter((run) => (!query.computerId || run.computerId === query.computerId)
        && (!query.state || run.state === query.state)
        && (!query.chatId || (run.actor.kind !== "swarm_child" && run.actor.chatId === query.chatId)));
      return { runs: matching.slice(0, query.limit), nextCursor: null };
    }, call?.signal),
    get: ({ runId }, call) => fixtureCall(options, () => mustGet(runId), call?.signal),
    steps: ({ runId }, call) => fixtureCall(options, () => ({ steps: steps.filter((step) => step.runId === runId), nextCursor: null }), call?.signal),
    stop: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (!ACTIVE_BROWSER_RUN_STATES.includes(run.state)) throw new Error("invalid_action");
      return { state: "stopped", phase: "idle", reason: "Stopped by you", approval: null, endedAt: now().toISOString(), controlSince: null };
    }), call?.signal),
    takeControl: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (!["browsing", "waiting_approval", "handoff"].includes(run.state)) throw new Error("invalid_action");
      return { state: "owner_control", phase: "human", controlSince: now().toISOString() };
    }), call?.signal),
    handBack: ({ runId, baseRevision }, call) => fixtureCall(options, () => write(runId, baseRevision, (run) => {
      if (run.state !== "owner_control") throw new Error("invalid_action");
      return { state: "browsing", phase: "agent", approval: null, controlSince: null };
    }), call?.signal),
    decide: ({ runId, approvalId, decision }, call) => fixtureCall(options, () => {
      const run = mustGet(runId);
      const approval = run.approval;
      if (!approval || approval.approvalId !== approvalId) throw new Error("stale_approval");
      if (decision === "allow_in_chat" && (NO_CHAT_GRANT_RISK_CLASSES as readonly BrowserRiskClass[]).includes(approval.riskClass)) throw new Error("invalid_action");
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
        settleFirstUse(computerId, state === "allowed");
        return next;
      }, call?.signal),
      list: (call) => fixtureCall(options, listAccess, call?.signal),
      setMode: ({ mode }, call) => fixtureCall(options, () => {
        for (const [id, row] of access) access.set(id, { ...row, mode, revision: row.revision + 1 });
        return listAccess();
      }, call?.signal),
    },
    preapprovals: {
      list: (call) => fixtureCall(options, () => ({ groups }), call?.signal),
      revoke: ({ rabbitId, routineId }, call) => fixtureCall(options, () => {
        groups = groups.filter((group) => !(group.rabbitId === rabbitId && group.routineId === routineId));
        return { groups };
      }, call?.signal),
    },
  };
}
