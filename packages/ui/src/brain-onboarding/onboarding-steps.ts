import type { ComponentType } from "react";

/**
 * Her onboarding step registry (interfaces.md: `registerOnboardingStep`, for WS-16 D1/D4). A step
 * renders between the suggestions and the summary; `onDone` moves on. Bounded and ordered.
 */
export interface OnboardingStepProps { onDone(): void }
export interface OnboardingStep {
  id: string;
  title: string;
  component: ComponentType<OnboardingStepProps>;
  /** Shown only while this flag is on (the host resolves it). */
  flag?: string;
}

const MAX_STEPS = 16;
const steps = new Map<string, OnboardingStep>();
const listeners = new Set<() => void>();
let snapshot: readonly OnboardingStep[] = [];

export function registerOnboardingStep(step: OnboardingStep): () => void {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(step.id)) throw new Error(`[brain-onboarding] invalid step id "${step.id}"`);
  if (steps.has(step.id)) throw new Error(`[brain-onboarding] duplicate step "${step.id}"`);
  if (steps.size >= MAX_STEPS) throw new Error("[brain-onboarding] too many steps");
  steps.set(step.id, step);
  snapshot = [...steps.values()];
  for (const listener of listeners) listener();
  return () => {
    if (steps.get(step.id) !== step) return;
    steps.delete(step.id);
    snapshot = [...steps.values()];
    for (const listener of listeners) listener();
  };
}

export const onboardingSteps = {
  list: () => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
