import { createContext, type RefCallback } from "react";

export const RegisterTarget = createContext<RefCallback<HTMLDivElement> | null>(null);
export const OnboardingChatTarget = createContext<HTMLDivElement | null>(null);
