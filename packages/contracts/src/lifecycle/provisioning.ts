/**
 * Honest provisioning steps (spec 2792 LC-8, Figma L4.3 3183:123887),
 * derived from the journey's stage. Each step has a deadline: past it the
 * step shows as stalled with Retry, never a spinner forever. Time left comes
 * from typical step durations and is shown only while the step is within
 * them; it never counts below zero.
 */
export const JOURNEY_STAGES = ["creating_server", "booting", "registering", "finalizing"] as const;
export type JourneyStage = (typeof JOURNEY_STAGES)[number];

export const PROVISIONING_STEP_DEADLINE_MS = 10 * 60_000;

export const PROVISIONING_STEPS = [
  { id: "payment", label: "Payment confirmed", typicalMs: 0 },
  { id: "computer", label: "Computer created", typicalMs: 60_000 },
  { id: "install", label: "Installing Matrix", typicalMs: 120_000 },
  { id: "terminals", label: "Starting terminals", typicalMs: 30_000 },
  { id: "secure", label: "Securing the connection", typicalMs: 20_000 },
] as const;
export type ProvisioningStepId = (typeof PROVISIONING_STEPS)[number]["id"];

const STAGE_TO_STEP: Record<JourneyStage, number> = { creating_server: 1, booting: 2, registering: 3, finalizing: 4 };

export interface ProvisioningStepView {
  id: ProvisioningStepId;
  label: string;
  state: "done" | "active" | "pending" | "stalled";
}

export interface ProvisioningStepsModel {
  steps: ProvisioningStepView[];
  /** Whole minutes left (at least 1) while within typical durations; null otherwise. */
  minutesLeft: number | null;
  stalled: boolean;
}

export function provisioningStepsModel(input: {
  stage: JourneyStage;
  /** When the current stage began (the journey's startedAt is the build start). */
  startedAt: string;
  now: Date;
  /** Free owners claim a plan instead of paying. */
  free?: boolean;
}): ProvisioningStepsModel {
  const active = STAGE_TO_STEP[input.stage];
  const elapsed = Math.max(0, input.now.getTime() - Date.parse(input.startedAt));
  const typicalBefore = PROVISIONING_STEPS.slice(1, active).reduce((sum, step) => sum + step.typicalMs, 0);
  const stalled = !Number.isFinite(elapsed) || elapsed - typicalBefore > PROVISIONING_STEP_DEADLINE_MS;
  const steps = PROVISIONING_STEPS.map((step, index): ProvisioningStepView => ({
    id: step.id,
    label: index === 0 && input.free ? "Free plan claimed" : step.label,
    state: index < active ? "done" : index === active ? (stalled ? "stalled" : "active") : "pending",
  }));
  const remainingTypical = PROVISIONING_STEPS.slice(active).reduce((sum, step) => sum + step.typicalMs, 0)
    - Math.max(0, elapsed - typicalBefore);
  const minutesLeft = stalled || remainingTypical <= 0 ? null : Math.max(1, Math.ceil(remainingTypical / 60_000));
  return { steps, minutesLeft, stalled };
}
