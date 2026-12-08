import { createContext } from "react";

export interface OnboardingChatDestination {
  element: HTMLDivElement;
  dismissOverlay(): void;
}

export const RegisterTarget = createContext<((target: OnboardingChatDestination) => () => void) | null>(null);
export const OnboardingChatTarget = createContext<OnboardingChatDestination | null>(null);
