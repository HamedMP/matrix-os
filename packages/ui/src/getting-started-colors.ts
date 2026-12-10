import { onboardingChecklist } from "@matrix-os/brand";

export type GettingStartedColors = Readonly<Record<keyof typeof onboardingChecklist.colors, string>>;

const legacy = onboardingChecklist.colors;
const studio: GettingStartedColors = {
  surface: `var(--studio-surface-raised, ${legacy.surface})`,
  border: `var(--studio-border-default, ${legacy.border})`,
  text: `var(--studio-text-primary, ${legacy.text})`,
  subtleText: `var(--studio-text-muted, ${legacy.subtleText})`,
  progressTrack: `var(--studio-border-default, ${legacy.progressTrack})`,
  progressFill: `var(--studio-brand-accent, ${legacy.progressFill})`,
  completed: `var(--studio-brand-accent, ${legacy.completed})`,
};

export function gettingStartedColors(studioEnabled: boolean): GettingStartedColors {
  return studioEnabled ? studio : legacy;
}
