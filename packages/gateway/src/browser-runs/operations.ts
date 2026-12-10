import type { Kysely } from "kysely";
import { appOsFailure, type AppOsCallReply, type AppOsErrorCode } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import { BrowserRunLifecycle } from "./run-lifecycle.js";
import { BrowserRunsError, BrowserRunsStore } from "./store.js";
import { BrowserSettingsStore } from "./settings-store.js";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";

/** How often expired holds stop and old runs are pruned. */
export const BROWSER_RUNS_SWEEP_MS = 60_000;

// A failed resume leaves the agent waiting (its next action fails safe); log it without page details.
const reportBroker = (error: unknown) => console.warn("[browser-runs] broker control failed", error instanceof Error ? error.name : "UnknownError");

const FAILURE: Record<BrowserRunsError["code"], Exclude<AppOsErrorCode, "approval_required">> = {
  not_found: "not_found", conflict: "conflict", stale_approval: "conflict", invalid_action: "invalid_request", no_access: "denied", rate_limited: "busy",
};

/**
 * Serves `browser.runs.*`, `browser.agentAccess.*` and `browser.preapprovals.*` (spec 2787 browser-use) from
 * the owner database, behind `browser_agent_runs`. Owner-only operations refuse app callers here as well as
 * in the bindings (defence in depth). Errors are App OS codes only; nothing about pages or URLs is logged.
 */
export function registerBrowserRunOperations(deps: {
  kysely: () => Kysely<any> | null;
  now?: () => Date;
  /** The live view relay's ticket issuer, bound to the computer's owner; absent until the view is wired. */
  viewTicket?: (run: { runId: string; windowId: string | null; state: string; phase: string }) => { ticket: string; expiresAt: string };
  /** The shared Chrome broker's control of a ledger run; false when the run isn't active there. */
  brokerControl?: (ledgerRunId: string, action: "takeover" | "resume") => Promise<boolean>;
  /** This computer, for Settings › Browser's profile list (defaults to the runtime slot's Studio id). */
  settingsComputer?: { computerId: string; computerName: string };
}): {
  close(): Promise<void>;
  store(): Promise<BrowserRunsStore | null>;
  /** The agent side (broker, bot runtime) over the same database; null without one. */
  lifecycle(): Promise<BrowserRunLifecycle | null>;
} {
  let ready: Promise<BrowserRunsStore> | null = null;
  const store = async (): Promise<BrowserRunsStore | null> => {
    const db = deps.kysely();
    if (!db) return null;
    ready ??= (async () => {
      const created = new BrowserRunsStore(db, deps.now);
      await created.bootstrap();
      return created;
    })().catch((error: unknown) => { ready = null; throw error; });
    return ready;
  };

  // Settings › Browser: bootstrapped after the runs store, whose agent access row it reads for sign-ins.
  let settingsReady: Promise<BrowserSettingsStore> | null = null;
  const settings = (): Promise<BrowserSettingsStore> => {
    settingsReady ??= (async () => {
      const db = deps.kysely();
      if (!db) throw new Error("owner database unavailable");
      const computer = deps.settingsComputer
        ?? { computerId: studioComputerIdForSlot(process.env.MATRIX_RUNTIME_SLOT || "primary"), computerName: "Main computer" };
      const created = new BrowserSettingsStore(db, computer);
      await created.bootstrap();
      return created;
    })().catch((error: unknown) => { settingsReady = null; throw error; });
    return settingsReady;
  };

  type Handler = (runs: BrowserRunsStore, ctx: OperationContext) => Promise<unknown>;
  const serve = async (ctx: OperationContext, handler: Handler, ownerOnly = false): Promise<AppOsCallReply> => {
    if (!await ctx.isEnabled("browser_agent_runs")) return appOsFailure("unavailable");
    if (ownerOnly && ctx.caller.kind !== "owner") return appOsFailure("denied");
    let runs: BrowserRunsStore | null;
    try {
      runs = await store();
    } catch (error: unknown) {
      console.warn("[browser-runs] store unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
    if (!runs) return appOsFailure("unavailable");
    try {
      return { ok: true, result: await handler(runs, ctx) };
    } catch (error: unknown) {
      if (error instanceof BrowserRunsError) return appOsFailure(FAILURE[error.code]);
      console.warn("[browser-runs] operation failed", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  };

  registerOperationHandler("browser.runs.list", (_p, input, ctx) => serve(ctx, (runs) => runs.list({ ...input, limit: input.limit ?? 50 })));
  registerOperationHandler("browser.runs.get", (_p, input, ctx) => serve(ctx, (runs) => runs.get(input.runId)));
  registerOperationHandler("browser.runs.steps", (_p, input, ctx) => serve(ctx, (runs) => runs.steps(input.runId, input.cursor)));
  registerOperationHandler("browser.runs.stop", (_p, input, ctx) => serve(ctx, (runs) => runs.stop(input.runId, input.baseRevision)));
  // V2b: the broker stops the agent before the store says the owner has control; a refused store write gives
  // the page back. Hand back records first, then resumes the agent.
  registerOperationHandler("browser.runs.takeControl", (_p, input, ctx) => serve(ctx, async (runs) => {
    const took = deps.brokerControl ? await deps.brokerControl(input.runId, "takeover") : false;
    try {
      return await runs.takeControl(input.runId, input.baseRevision);
    } catch (error: unknown) {
      if (took) await deps.brokerControl!(input.runId, "resume").catch(reportBroker);
      throw error;
    }
  }, true));
  registerOperationHandler("browser.runs.handBack", (_p, input, ctx) => serve(ctx, async (runs) => {
    const run = await runs.handBack(input.runId, input.baseRevision);
    await deps.brokerControl?.(input.runId, "resume").catch(reportBroker);
    return run;
  }, true));
  registerOperationHandler("browser.runs.decide", (_p, input, ctx) => serve(ctx, (runs) => runs.decide(input.runId, input.approvalId, input.decision), true));
  registerOperationHandler("browser.stream.open", async (_p, input, ctx) => {
    const issue = deps.viewTicket;
    if (!issue) return appOsFailure("unavailable");
    // The run must exist and be the owner's before a ticket is minted for it.
    return serve(ctx, async (runs) => issue(await runs.get(input.runId)), true);
  });
  registerOperationHandler("browser.agentAccess.get", (_p, input, ctx) => serve(ctx, (runs) => runs.access(input.computerId)));
  registerOperationHandler("browser.agentAccess.list", (_p, _input, ctx) => serve(ctx, (runs) => runs.listAccess()));
  registerOperationHandler("browser.agentAccess.set", (_p, input, ctx) => serve(ctx, (runs) => runs.setAccess(input), true));
  registerOperationHandler("browser.agentAccess.setMode", (_p, input, ctx) => serve(ctx, (runs) => runs.setMode(input.mode), true));
  registerOperationHandler("browser.preapprovals.list", (_p, _input, ctx) => serve(ctx, (runs) => runs.listPreapprovals()));
  registerOperationHandler("browser.preapprovals.revoke", (_p, input, ctx) => serve(ctx, (runs) => runs.revokePreapprovals(input.rabbitId, input.routineId), true));
  registerOperationHandler("browser.settings.get", (_p, _input, ctx) => serve(ctx, async () => (await settings()).get()));
  registerOperationHandler("browser.settings.set", (_p, input, ctx) => serve(ctx, async () => (await settings()).set(input), true));

  const sweep = setInterval(() => {
    void store().then((runs) => runs?.sweep()).catch((error: unknown) => {
      console.warn("[browser-runs] sweep failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, BROWSER_RUNS_SWEEP_MS);
  sweep.unref?.();

  return {
    store,
    async lifecycle() {
      const db = deps.kysely();
      const runs = await store();
      return db && runs ? new BrowserRunLifecycle(db, runs, deps.now) : null;
    },
    async close() {
      clearInterval(sweep);
      ready = null;
    },
  };
}
