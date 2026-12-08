/**
 * The Team sweeper's interval (spec 2789 §11; codex #4128 round 3, P1-8).
 *
 * Every task of a tick is started and followed to its own end. A task that fails is logged by
 * its name and never hides the tasks still running: the tick is over only when all of them have
 * settled. While a tick runs, the next interval does nothing, so two ticks never overlap.
 * `stop()` clears the interval and waits for a running tick, up to `shutdownWaitMs`, so the
 * pool owner can close the pool after the sweeper's Clerk calls and writes have ended.
 */
export type SweepTask = readonly [name: string, run: () => Promise<unknown>];

export interface TeamSweeper {
  stop(): Promise<void>;
}

export function startTeamSweeper(options: { tasks: readonly SweepTask[]; intervalMs: number; shutdownWaitMs: number }): TeamSweeper {
  let running: Promise<void> | undefined;
  const tick = () => {
    if (running) return;
    // Each failure is logged when it happens; `allSettled` then waits for the tasks still running.
    running = Promise.allSettled(options.tasks.map(async ([name, run]) => {
      try {
        await run();
      } catch (error: unknown) {
        console.warn("[team] sweep task failed", name, error instanceof Error ? error.name : "UnknownError");
      }
    })).then(() => { running = undefined; });
  };
  let timer: ReturnType<typeof setInterval> | undefined = setInterval(tick, options.intervalMs);
  timer.unref?.();
  return {
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (!running) return;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([running, new Promise((resolve) => { deadline = setTimeout(resolve, options.shutdownWaitMs); })]);
      if (deadline) clearTimeout(deadline);
    },
  };
}
