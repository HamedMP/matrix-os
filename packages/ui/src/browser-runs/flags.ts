/**
 * Spec 2787 browser-use §Flags: browser use shows only when the program, WS-9 and its own flag are all on.
 * Registry entries carry one flag (`browser_agent_runs`); mounts outside Studio check all three.
 */
export const BROWSER_RUNS_REQUIRED_FLAGS = ["studio_v2", "studio_v2_ws9", "browser_agent_runs"] as const;

/** Fails closed: any missing flag hides browser use. */
export function browserRunsEnabled(isFlagOn: (flag: string) => boolean): boolean {
  return BROWSER_RUNS_REQUIRED_FLAGS.every((flag) => isFlagOn(flag));
}
