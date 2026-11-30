import { Platform } from "react-native";
import { queuePushChange } from "@/lib/push-registration-sync";
import { unregisterPushDelivery } from "@/lib/push";
import { parseHostedGatewayUrl } from "@/lib/storage";
import { beginNotificationScope } from "./native-state";

const DELIVERY_DETACH_DEADLINE_MS = 8_000;
let signingOut = false;

export function isNotificationSignOutInProgress(): boolean {
  return signingOut;
}

/** Stop local notifications and detach this install before clearing Clerk. */
export async function signOutWithNotifications(input: {
  ownerId: string | undefined | null;
  getToken: () => Promise<string | null>;
  signOut: () => Promise<void>;
}): Promise<void> {
  if (signingOut) return;
  if (Platform.OS === "web") return input.signOut();
  signingOut = true;
  try {
    try {
      const previous = await beginNotificationScope(null, null).ready;
      if (previous && previous.ownerId === input.ownerId) {
        const gateways = [previous.gatewayUrl, ...previous.knownGateways].filter((url): url is string =>
          Boolean(url && parseHostedGatewayUrl(url)?.handle));
        await detachDelivery(gateways, input.getToken);
      }
    } catch (error: unknown) {
      console.warn("[mobile] Notification sign-out cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    await input.signOut();
  } finally {
    signingOut = false;
  }
}


async function detachDelivery(gateways: string[], getToken: () => Promise<string | null>): Promise<void> {
  if (gateways.length === 0) return;
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => { deadline.abort(); resolve(); }, DELIVERY_DETACH_DEADLINE_MS);
  });
  try {
    const detach = queuePushChange(async () => {
      if (deadline.signal.aborted) return;
      const token = await getToken();
      if (!token) return;
      for (const gatewayUrl of new Set(gateways)) {
        if (deadline.signal.aborted) break;
        try {
          await unregisterPushDelivery({ gatewayUrl, clerkToken: token, signal: deadline.signal });
        } catch (error: unknown) {
          if (!deadline.signal.aborted) {
            console.warn("[mobile] Push delivery unregister unavailable", error instanceof Error ? error.name : "UnknownError");
          }
        }
      }
    });
    await Promise.race([detach, expired]);
  } finally {
    clearTimeout(timer);
  }
}
