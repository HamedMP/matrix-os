"use client";

import { useCallback, useContext, useState, type ReactNode, type RefCallback } from "react";
import { useMatrixAgentStore } from "../matrix-agent/matrix-agent-store.js";
import { OnboardingChatTarget, RegisterTarget, type OnboardingChatDestination } from "./chat-target.js";

export function OnboardingChatTargetProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<OnboardingChatDestination | null>(null);
  const register = useCallback((destination: OnboardingChatDestination) => {
    setTarget(destination);
    return () => setTarget(current => current === destination ? null : current);
  }, []);
  return <RegisterTarget value={register}><OnboardingChatTarget value={target}>{children}</OnboardingChatTarget></RegisterTarget>;
}

/** The open overlay or docked panel supplies a destination within the current shell. */
export function OnboardingChatSlot() {
  const register = useContext(RegisterTarget);
  const store = useMatrixAgentStore();
  const attach = useCallback<RefCallback<HTMLDivElement>>(element => {
    if (!element || !register) return;
    return register({
      element,
      dismissOverlay() {
        if (store.getSnapshot().surface === "overlay") store.close();
      },
    });
  }, [register, store]);
  return <div ref={attach} className="mxo-chat-slot" />;
}
