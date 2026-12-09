/**
 * CSS custom property with the space the Guardian's bottom slot covers on
 * narrow screens. GuardianOnboardingLayer sets it only while that slot is
 * mounted; onboarding scroll containers pad by it so their actions can scroll
 * above the card. Unset means 0px.
 */
export const GUARDIAN_BOTTOM_INSET_VAR = "--guardian-bottom-inset";

/** Bottom padding for an onboarding scroll container: `base` plus the inset. */
export function guardianBottomInsetPadding(base = "0px"): string {
  return `calc(${base} + var(${GUARDIAN_BOTTOM_INSET_VAR}, 0px))`;
}
