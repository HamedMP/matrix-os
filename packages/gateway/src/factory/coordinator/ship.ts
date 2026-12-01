/**
 * The ship gate poller (spec 2730 "Stage engine" 3, ship): every 2 minutes, and on each factory PR webhook, read PR state and checks with the GitHub
 * read port. A merge moves the card to Done, then ends the run with its outcome; a close without merge ends it `closed_unmerged`; either one cancels a
 * stage still working (a merge during review or rework). CI results release `waiting_ci`. GitHub failures are logged and retried on the next poll.
 */
import type { RunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { classifyMergedOutcome } from "./outcome.js";
import { cancelActiveStage, finishRun, isActiveRun, loadDefinition, moveCard, patchRun } from "./run-ops.js";
import type { FactoryPrEvent } from "./types.js";

export const SHIP_POLL_MS = 2 * 60 * 1000;

export function createShipPoller(ctx: CoordinatorContext, engine: FactoryEngine) {
  /** False when reading the pull request or settling its merge failed; the next poll retries. */
  function pollRun(run: RunRow): Promise<boolean> {
    return ctx.runLock(run.id, async () => {
      const fresh = await ctx.store.getRun(run.id);
      return fresh ? pollLocked(fresh) : true;
    });
  }

  async function pollLocked(run: RunRow): Promise<boolean> {
    if (!ctx.github || !run.pr_number || !isActiveRun(run)) return true;
    const def = await loadDefinition(ctx, run);
    if (!def) return true;
    let pr;
    try {
      pr = await ctx.github.pullRequest(def.repo, run.pr_number);
    } catch (error) {
      ctx.log("pull request poll failed", error);
      return false;
    }
    if (!pr) return true;
    if (pr.state === "merged") {
      let outcome: "merged_clean" | "merged_rework" = "merged_rework";
      try {
        const commits = await ctx.github.commits(def.repo, run.pr_number);
        outcome = classifyMergedOutcome(commits, run.pr_opened_at ? new Date(run.pr_opened_at) : null, ctx.github.appLogins);
      } catch (error) {
        // Without the commit list the outcome is unknown; retry on the next poll rather than guess.
        ctx.log("pull request commits read failed", error);
        return false;
      }
      // The card reaches Done while the run is still active, so a failed move or a crash is retried by the next poll.
      if (!(await moveCard(ctx, run, "merged"))) return false;
      // A merge during review or rework ends the run: stop its employee first.
      await cancelActiveStage(ctx, run, "cancelled");
      await finishRun(ctx, run.id, {
        status: "done", outcome, prState: "merged", mergedAt: pr.mergedAt ? new Date(pr.mergedAt) : ctx.now(), message: "Merged. The run is done.",
      });
      return true;
    }
    if (pr.state === "closed") {
      await cancelActiveStage(ctx, run, "cancelled");
      await finishRun(ctx, run.id, { status: "done", outcome: "closed_unmerged", prState: "closed", message: "The pull request was closed without a merge." });
      return true;
    }
    if (pr.state !== run.pr_state) await patchRun(ctx, run.id, (current) => (current.pr_state === pr.state ? null : { patch: { prState: pr.state } }));
    if (run.status === "waiting_ci" && (pr.checks === "success" || pr.checks === "failure")) {
      await engine.ciFinished(run, pr.checks === "success", pr.checksSummary ?? null);
    }
    return true;
  }

  return {
    pollRun,
    /** Poll every run waiting at the ship gate or on CI. */
    async pollAll(): Promise<void> {
      for (const run of await ctx.store.listActiveRuns()) {
        if (run.status !== "waiting_human" && run.status !== "waiting_ci" && run.status !== "running") continue;
        if (!run.pr_number) continue;
        try {
          await pollRun(run);
        } catch (error) {
          ctx.log("ship poll failed", error);
        }
      }
    },
    /** A factory PR changed on GitHub: poll that run now. */
    async onPrEvent(event: FactoryPrEvent): Promise<void> {
      for (const run of await ctx.store.listActiveRuns()) {
        if (run.pr_number !== event.prNumber) continue;
        const def = await loadDefinition(ctx, run);
        if (def?.repo.toLowerCase() !== event.repo.toLowerCase()) continue;
        await pollRun(run);
      }
    },
  };
}

export type FactoryShipPoller = ReturnType<typeof createShipPoller>;
