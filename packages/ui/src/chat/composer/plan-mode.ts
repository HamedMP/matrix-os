/** Plan mode (spec 2783 R4): `review` is the canonical interaction mode coding drivers map to "plan first". */
export const PLAN_INTERACTION_MODE = "review";
export const ACT_INTERACTION_MODE = "default";
export const PLAN_MODE_SENTENCE = "Matrix plans first and asks before changing anything";
export const APPROVE_PLAN_TEXT = "Go ahead with the plan.";
export const PLAN_MODE_UNAVAILABLE = "This agent can't plan first. Pick a Claude or OpenCode model to use Plan mode.";

/**
 * Codex keeps the sandbox it launched with for the whole session, so a read-only Plan session cannot then act on
 * "Go ahead with the plan" (and a writable session cannot plan safely). Plan mode stays hidden for Codex until the
 * gateway can relaunch its session between Plan and Act; the gateway also refuses unsafe Plan turns.
 */
const PLAN_UNENFORCEABLE_DRIVERS = new Set(["codex"]);

export function planModeSupported(interactionModes: readonly string[] | undefined, driverKind?: string): boolean {
  if (driverKind && PLAN_UNENFORCEABLE_DRIVERS.has(driverKind)) return false;
  return Boolean(interactionModes?.includes(PLAN_INTERACTION_MODE) && interactionModes.includes(ACT_INTERACTION_MODE));
}

/**
 * A plan is waiting for approval when the latest message is the reply of a completed Plan-mode run. Derived from the
 * run, not from the composer toggle: switching to Plan after an ordinary reply offers nothing, and switching away
 * after a real plan keeps Approve until the follow-up turn is sent.
 */
export function planAwaitingApproval(detail: {
  messages: ReadonlyArray<{ role: string; runId?: string | null }>;
  runs: ReadonlyArray<{ id: string; interactionMode: string; status: string }>;
} | null | undefined): boolean {
  const last = detail?.messages.at(-1);
  if (!detail || last?.role !== "assistant" || !last.runId) return false;
  const run = detail.runs.find((candidate) => candidate.id === last.runId);
  return run?.interactionMode === PLAN_INTERACTION_MODE && run.status === "completed";
}

/** The mode a toggle press moves to. */
export function nextPlanInteractionMode(current: string | undefined): string {
  return current === PLAN_INTERACTION_MODE ? ACT_INTERACTION_MODE : PLAN_INTERACTION_MODE;
}
