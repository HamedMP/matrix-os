import { useEffect, useState } from "react";
import type { BrainClient } from "./brain-client.js";

/**
 * Whether "Meet your brain" can open: the gateway answers the onboarding route (brain_her on) and
 * whether a session is waiting to be continued. Off, unreachable or loading all read as unavailable.
 */
export function useHerAvailable(client: BrainClient): { available: boolean; resumable: boolean } {
  const [state, setState] = useState({ available: false, resumable: false });
  useEffect(() => {
    let cancelled = false;
    const onboarding = client.onboarding;
    if (!onboarding) return;
    onboarding.get().then((session) => {
      if (!cancelled) setState({ available: true, resumable: session !== null && session.stage !== "hello" });
    }).catch((error: unknown) => {
      if (cancelled) return;
      console.debug("[brain] onboarding unavailable:", error instanceof Error ? error.name : typeof error);
      setState({ available: false, resumable: false });
    });
    return () => { cancelled = true; };
  }, [client]);
  return state;
}
