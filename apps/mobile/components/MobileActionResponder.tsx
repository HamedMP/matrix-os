import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect } from "react";

import { capture } from "@/lib/analytics";
import {
  ACTION_IDS,
  ensureMobileActionCategory,
  outcomeNotice,
  parsePushAction,
  postLocalNotice,
  submitPushAction,
} from "@/lib/notifications/mobile-actions";
import { resolveWs17SubFlag } from "@/lib/ws17-flags";

const MAX_HANDLED = 64;
const handled: string[] = [];

function once(key: string): boolean {
  if (handled.includes(key)) return false;
  handled.push(key);
  if (handled.length > MAX_HANDLED) handled.shift();
  return true;
}

/**
 * Approve, Deny and Open in Matrix on an approval push (spec 2794 MB-I7,
 * M4.11), behind `ws17_push_actions`. Renders nothing. Default taps stay
 * with NotificationRouter.
 */
export function MobileActionResponder() {
  const router = useRouter();
  useEffect(() => {
    let active = true;
    let subscription: Notifications.EventSubscription | null = null;

    const handle = async (response: Notifications.NotificationResponse) => {
      const id = response.actionIdentifier;
      if (id !== ACTION_IDS.approve && id !== ACTION_IDS.deny && id !== ACTION_IDS.open) return;
      if (!once(`${response.notification.request.identifier}:${id}`)) return;
      const data = parsePushAction(response.notification.request.content.data);
      if (id === ACTION_IDS.open || !data) {
        router.push("/inbox" as never);
        return;
      }
      const outcome = await submitPushAction(data, id === ACTION_IDS.approve ? "approve" : "deny");
      capture("mobile_approval_decided", { source: "push", result: outcome.result });
      const notice = outcomeNotice(outcome);
      if (notice) await postLocalNotice(notice);
    };

    void resolveWs17SubFlag("ws17_push_actions").then(async (enabled) => {
      if (!active || !enabled) return;
      try {
        await ensureMobileActionCategory();
      } catch (error: unknown) {
        console.warn("[mobile] approval category unavailable", error instanceof Error ? error.name : typeof error);
      }
      if (!active) return;
      subscription = Notifications.addNotificationResponseReceivedListener((response) => void handle(response));
      // A cold start from an action button delivers the response before any listener existed.
      const launch = Notifications.getLastNotificationResponse();
      if (launch) void handle(launch);
    });
    return () => {
      active = false;
      subscription?.remove();
    };
  }, [router]);
  return null;
}
