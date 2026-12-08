import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useState } from "react";
import { shouldShowPushPrePrompt, type PushPermission } from "@matrix-os/contracts/mobile";

const DISMISSED_KEY = "matrix.mobile.push-preprompt.dismissed-at";

export async function readPushPermission(): Promise<PushPermission> {
  try {
    const status = await Notifications.getPermissionsAsync();
    if (status.granted) return "granted";
    return status.canAskAgain === false || status.status === "denied" ? "denied" : "undetermined";
  } catch (error: unknown) {
    console.warn("[mobile] notification permission unreadable", error instanceof Error ? error.name : typeof error);
    return "unsupported";
  }
}

/**
 * The push pre-prompt at the value moment (spec 2794 MB-A7): after the first
 * agent ran, never at launch; "Not now" waits for the next needs-you, at most
 * once per 7 days; the system alert only follows Allow.
 */
// swarm-stub: `agentStarted` stands in for WS-16 growth.getFirstRun().agent_started.
export function usePushPrePrompt(input: { agentStarted: boolean; needsYouNow: boolean }) {
  const [permission, setPermission] = useState<PushPermission | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null | undefined>(undefined);
  // Read once per mount: the cooldown is days long, so a mount-time clock is exact enough.
  const [now] = useState(() => Date.now());
  useEffect(() => {
    let active = true;
    void Promise.all([readPushPermission(), AsyncStorage.getItem(DISMISSED_KEY)]).then(([current, stored]) => {
      if (!active) return;
      setPermission(current);
      const parsed = stored ? Number(stored) : NaN;
      setDismissedAt(Number.isFinite(parsed) ? parsed : null);
    }).catch((error: unknown) => {
      console.warn("[mobile] push prompt state unreadable", error instanceof Error ? error.name : typeof error);
    });
    return () => {
      active = false;
    };
  }, []);

  const visible = permission !== null && dismissedAt !== undefined
    && shouldShowPushPrePrompt({ surface: "native", permission, agentStarted: input.agentStarted, needsYouNow: input.needsYouNow, lastDismissedAt: dismissedAt }, now);

  const notNow = useCallback(() => {
    const at = Date.now();
    setDismissedAt(at);
    void AsyncStorage.setItem(DISMISSED_KEY, String(at)).catch((error: unknown) => {
      console.warn("[mobile] push prompt dismissal not saved", error instanceof Error ? error.name : typeof error);
    });
  }, []);

  const allow = useCallback(async (): Promise<PushPermission> => {
    try {
      const result = await Notifications.requestPermissionsAsync();
      const next: PushPermission = result.granted ? "granted" : "denied";
      setPermission(next);
      return next;
    } catch (error: unknown) {
      console.warn("[mobile] notification permission request failed", error instanceof Error ? error.name : typeof error);
      setPermission("denied");
      return "denied";
    }
  }, []);

  return { visible, permission, notNow, allow };
}
