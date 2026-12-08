import { shouldShowPushPrePrompt, type PushPermission } from "@matrix-os/contracts/mobile";

const DISMISSED_KEY = "matrix.web-push.preprompt.dismissed-at";

/** This browser's notification permission; "unsupported" without the Notification and Push APIs. */
export function readWebPushPermission(): PushPermission {
  if (typeof window === "undefined" || typeof window.Notification === "undefined" || !navigator.serviceWorker) return "unsupported";
  const value = window.Notification.permission;
  return value === "granted" ? "granted" : value === "denied" ? "denied" : "undetermined";
}

export function readDismissedAt(): number | null {
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  } catch (error: unknown) {
    console.warn("[web-push] dismissal unreadable", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

export function rememberDismissed(at: number): void {
  try {
    window.localStorage.setItem(DISMISSED_KEY, String(at));
  } catch (error: unknown) {
    console.warn("[web-push] dismissal not saved", error instanceof Error ? error.name : typeof error);
  }
}

export function shouldShowWebPushPrompt(input: { agentStarted: boolean; needsYouNow: boolean; now: number }): boolean {
  return shouldShowPushPrePrompt({
    surface: "web",
    permission: readWebPushPermission(),
    agentStarted: input.agentStarted,
    needsYouNow: input.needsYouNow,
    lastDismissedAt: readDismissedAt(),
  }, input.now);
}

/**
 * Asks the browser after our pre-prompt's Allow (83.10). The first
 * notification confirms it works on this browser.
 * swarm-stub: subscribing the browser for delivery needs the gateway Web Push
 * channel and the platform VAPID key (NEEDS-HAMED: key is a secret).
 */
export async function requestWebPush(): Promise<PushPermission> {
  if (readWebPushPermission() === "unsupported") return "unsupported";
  const result = await window.Notification.requestPermission();
  if (result !== "granted") return result === "denied" ? "denied" : "undetermined";
  try {
    new window.Notification("Matrix", { body: "Notifications are on for this browser." });
  } catch (error: unknown) {
    console.warn("[web-push] confirmation notification unavailable", error instanceof Error ? error.name : typeof error);
  }
  return "granted";
}
