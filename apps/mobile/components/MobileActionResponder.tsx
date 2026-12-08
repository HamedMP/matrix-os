import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect } from "react";

import { capture } from "@/lib/analytics";
import { ACTION_IDS, answerPushAction, ensureMobileActionCategory, isActionResponse, postLocalNotice, registerMobileActionTask } from "@/lib/notifications/mobile-actions";
import { resolveWs17SubFlag } from "@/lib/ws17-flags";

/**
 * Approve, Deny and Open in Matrix on an approval push (spec 2794 MB-I7,
 * M4.11), behind `ws17_push_actions`, while the app runs; the background task
 * in push-action-task.ts answers them when it is closed. Renders nothing.
 * Default taps stay with NotificationRouter.
 */
export function MobileActionResponder() {
  const router = useRouter();
  useEffect(() => {
    let active = true;
    let subscription: Notifications.EventSubscription | null = null;

    const handle = async (response: Notifications.NotificationResponse) => {
      if (!isActionResponse(response)) return;
      const answered = await answerPushAction(response, {
        onOutcome: (outcome) => capture("mobile_approval_decided", { source: "push", result: outcome.result }),
      });
      if (answered === "open") router.push("/inbox" as never);
    };

    // A cold start from an action button: capture its response now, before any await, so it
    // always gets an outcome even if the flag check fails or times out.
    const launch = Notifications.getLastNotificationResponse();

    void resolveWs17SubFlag("ws17_push_actions").then(async (enabled) => {
      if (!active) return;
      if (!enabled) {
        if (launch && isActionResponse(launch) && (launch.actionIdentifier === ACTION_IDS.approve || launch.actionIdentifier === ACTION_IDS.deny)) {
          await postLocalNotice("Your answer wasn't sent. Open the Inbox to answer it.");
          router.push("/inbox" as never);
        }
        return;
      }
      try {
        await ensureMobileActionCategory();
        await registerMobileActionTask();
      } catch (error: unknown) {
        console.warn("[mobile] approval category unavailable", error instanceof Error ? error.name : typeof error);
      }
      if (!active) return;
      subscription = Notifications.addNotificationResponseReceivedListener((response) => void handle(response));
      // A cold start from an action button delivers the response before any listener existed.
      if (launch) void handle(launch);
    });
    return () => {
      active = false;
      subscription?.remove();
    };
  }, [router]);
  return null;
}
