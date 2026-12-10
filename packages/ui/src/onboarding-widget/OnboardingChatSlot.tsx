"use client";

import { useCallback, useContext, useState, type ReactNode, type RefCallback } from "react";
import { OnboardingChatTarget, RegisterTarget } from "./chat-target.js";

export function OnboardingChatTargetProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const register = useCallback<RefCallback<HTMLDivElement>>((node) => {
    if (!node) return;
    setTarget(node);
    return () => setTarget(current => current === node ? null : current);
  }, []);
  return <RegisterTarget value={register}><OnboardingChatTarget value={target}>{children}</OnboardingChatTarget></RegisterTarget>;
}

/** The open overlay or docked panel supplies a destination within the current shell. */
export function OnboardingChatSlot() {
  const register = useContext(RegisterTarget);
  return <div ref={register} className="mxo-chat-slot" />;
}
