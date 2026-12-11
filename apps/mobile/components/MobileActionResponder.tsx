import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect } from "react";

import { capture } from "@/lib/analytics";
import { ACTION_IDS, answerPushAction, ensureMobileActionCategory, isActionResponse, postLocalNotice, registerMobileActionTask } from "@/lib/notifications/mobile-actions";
import { LEGACY_SHELL_HREF } from "@/lib/studio/shell-href";
import { onWs17FlagIdentityChange, resolveStudioV2Mobile, resolveWs17SubFlag } from "@/lib/ws17-flags";

const MAX_SEEN = 64;
const ANSWER_IDS: readonly string[] = [ACTION_IDS.approve, ACTION_IDS.deny];
const OUR_IDS: readonly string[] = [ACTION_IDS.approve, ACTION_IDS.deny, ACTION_IDS.open];

type ActionResponse = Parameters<typeof answerPushAction>[0];

function responseKey(response: ActionResponse): string {
  return `${response.notification.request.identifier}:${response.actionIdentifier}`;
}

/** Clears the launch response only when it is the one just handled, so a later launch does not answer it again. */
function clearIfLast(key: string): void {
  try {
    const last = Notifications.getLastNotificationResponse();
    if (last && isActionResponse(last) && responseKey(last) === key) Notifications.clearLastNotificationResponse();
  } catch (error: unknown) {
    console.warn("[mobile] action response not cleared", error instanceof Error ? error.name : typeof error);
  }
}

/**
 * Approve, Deny and Open in Matrix on an approval push (spec 2794 MB-I7,
 * M4.11), behind `ws17_push_actions`, while the app runs; the background task
 * in push-action-task.ts answers them when it is closed. Renders nothing.
 * Default taps stay with NotificationRouter.
 *
 * It listens at mount, before any await: a tap while flags resolve is held
 * and handled once they do. The launch response and the listener may deliver
 * the same tap; it is handled once (Codex run 3 P1-1).
 */
export function MobileActionResponder() {
  const router = useRouter();
  useEffect(() => {
    let active = true;
    let enabled: boolean | null = null;
    const held: ActionResponse[] = [];
    const seen: string[] = [];

    const open = (href: string) => {
      try {
        router.push(href as never);
      } catch (error: unknown) {
        console.warn("[mobile] action route unavailable", error instanceof Error ? error.name : typeof error);
      }
    };

    // Flags are off: an answer was not sent. Say so, and open a screen that exists with or without Studio.
    const refuse = async (response: ActionResponse) => {
      const studio = await resolveStudioV2Mobile().catch((error: unknown) => {
        console.warn("[mobile] studio flag unavailable", error instanceof Error ? error.name : typeof error);
        return false;
      });
      if (!active) return;
      if (ANSWER_IDS.includes(response.actionIdentifier)) {
        try {
          await postLocalNotice(studio ? "Your answer wasn't sent. Open the Inbox to answer it." : "Your answer wasn't sent. Open Matrix to answer it.");
        } catch (error: unknown) {
          console.warn("[mobile] action notice unavailable", error instanceof Error ? error.name : typeof error);
        }
      }
      if (active) open(studio ? "/inbox" : LEGACY_SHELL_HREF);
    };

    const answer = async (response: ActionResponse, key: string) => {
      let failed = false;
      const answered = await answerPushAction(response, {
        onOutcome: (outcome) => {
          failed = outcome.result === "failed";
          capture("mobile_approval_decided", { source: "push", result: outcome.result });
        },
      });
      // Not delivered (offline, 503): the same button may be pressed again. Only a request in flight blocks a repeat.
      if (failed) forget(key);
      if (active && answered === "open") open("/inbox");
    };

    const forget = (key: string) => {
      const index = seen.indexOf(key);
      if (index >= 0) seen.splice(index, 1);
    };

    const handle = (response: ActionResponse) => {
      const key = responseKey(response);
      if (seen.includes(key)) return;
      seen.push(key);
      if (seen.length > MAX_SEEN) seen.shift();
      void (enabled ? answer(response, key) : refuse(response)).finally(() => clearIfLast(key));
    };

    const receive = (response: Notifications.NotificationResponse) => {
      if (!isActionResponse(response) || !OUR_IDS.includes(response.actionIdentifier)) return;
      if (enabled === null) {
        if (held.length < MAX_SEEN) held.push(response);
        return;
      }
      handle(response);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(receive);
    // A cold start from an action button delivers the response before any listener existed.
    try {
      const launch = Notifications.getLastNotificationResponse();
      if (launch) receive(launch);
    } catch (error: unknown) {
      console.warn("[mobile] launch action unavailable", error instanceof Error ? error.name : typeof error);
    }

    // Read for the signed-in account, and again when it changes; taps wait meanwhile (Codex run 4 P1-1).
    let generation = 0;
    const readFlag = () => {
      const mine = ++generation;
      enabled = null;
      void resolveWs17SubFlag("ws17_push_actions")
        .catch((error: unknown) => {
          console.warn("[mobile] push-action flag unavailable", error instanceof Error ? error.name : typeof error);
          return false;
        })
        .then(async (on) => {
          if (!active || mine !== generation) return;
          if (on) {
            try {
              await ensureMobileActionCategory();
              await registerMobileActionTask();
            } catch (error: unknown) {
              console.warn("[mobile] approval category unavailable", error instanceof Error ? error.name : typeof error);
            }
          }
          if (!active || mine !== generation) return;
          enabled = on;
          for (const response of held.splice(0)) handle(response);
        });
    };
    readFlag();
    const stopFollowingAccount = onWs17FlagIdentityChange(readFlag);
    return () => {
      active = false;
      stopFollowingAccount();
      subscription.remove();
    };
  }, [router]);
  return null;
}
