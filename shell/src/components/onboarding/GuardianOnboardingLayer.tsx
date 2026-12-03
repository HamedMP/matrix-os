"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ShellNotificationStack } from "@/components/ShellNotificationStack";
import {
  getShellNotificationHostServerSnapshot,
  getShellNotificationHostSnapshot,
  subscribeShellNotificationHost,
} from "@/components/shell-notification-host";
import type { JourneyPhase, JourneyState } from "@/hooks/useJourney";
import { GuardianHelpCard } from "./GuardianHelpCard";
import { GuardianNotice } from "./GuardianNotice";

/** The journey screens before a computer is built, where the notice is shown. */
const NOTICE_PHASES = new Set<JourneyPhase>([
  "account_required",
  "plan_required",
  "payment_settling",
  "install_choices_required",
  "provisioning",
]);

function subscribeNothing(): () => void {
  return () => {};
}

function getBody(): HTMLElement {
  return document.body;
}

function getNoBody(): null {
  return null;
}

/**
 * Guardian tip card and notice for the onboarding screens. They render in the
 * shared notification stack, which is fixed to the viewport, so they never
 * shift the page. Onboarding may sit behind a blurred, inert billing layer, so
 * without a registered stack host this portals its own stack to <body>.
 */
export function GuardianOnboardingLayer({
  state,
  onResolved,
  showNotice = true,
}: {
  state: JourneyState;
  onResolved: () => void;
  showNotice?: boolean;
}) {
  const host = useSyncExternalStore(
    subscribeShellNotificationHost,
    getShellNotificationHostSnapshot,
    getShellNotificationHostServerSnapshot,
  );
  const body = useSyncExternalStore(subscribeNothing, getBody, getNoBody);
  const message = state.guardianMessage;
  const notice = showNotice && NOTICE_PHASES.has(state.phase);
  if (!message && !notice) return null;

  const content = (
    <>
      {message ? <GuardianHelpCard key={message.id} message={message} onResolved={onResolved} /> : null}
      {notice ? <GuardianNotice /> : null}
    </>
  );
  if (host) return createPortal(content, host);
  if (!body) return null;
  return createPortal(<ShellNotificationStack registerHost={false}>{content}</ShellNotificationStack>, body);
}
