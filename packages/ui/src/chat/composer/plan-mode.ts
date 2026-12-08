/** Plan mode (spec 2783 R4): `review` is the canonical interaction mode coding drivers map to "plan first". */
export const PLAN_INTERACTION_MODE = "review";
export const ACT_INTERACTION_MODE = "default";
export const PLAN_MODE_SENTENCE = "Matrix plans first and asks before changing anything";
export const APPROVE_PLAN_TEXT = "Go ahead with the plan.";
export const PLAN_MODE_UNAVAILABLE = "This agent can't plan first. Pick a Claude, Codex or OpenCode model to use Plan mode.";

export function planModeSupported(interactionModes: readonly string[] | undefined): boolean {
  return Boolean(interactionModes?.includes(PLAN_INTERACTION_MODE) && interactionModes.includes(ACT_INTERACTION_MODE));
}

/** The mode a toggle press moves to. */
export function nextPlanInteractionMode(current: string | undefined): string {
  return current === PLAN_INTERACTION_MODE ? ACT_INTERACTION_MODE : PLAN_INTERACTION_MODE;
}
