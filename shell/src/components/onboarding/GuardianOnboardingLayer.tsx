"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { useDocumentBody } from "@/components/shell-notification-host";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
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

/** Below Tailwind's `sm` breakpoint the layer moves to the bottom edge. */
const NARROW_VIEWPORT_QUERY = "(max-width: 639px)";

function narrowViewportMedia(): MediaQueryList | null {
  return typeof window.matchMedia === "function" ? window.matchMedia(NARROW_VIEWPORT_QUERY) : null;
}

function subscribeNarrowViewport(onChange: () => void): () => void {
  const media = narrowViewportMedia();
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}

function getNarrowViewportSnapshot(): boolean {
  return narrowViewportMedia()?.matches ?? false;
}

function getNarrowViewportServerSnapshot(): boolean {
  return false;
}

/**
 * Guardian tip card and notice for the onboarding screens. Both sit in a slot
 * fixed to the viewport, so they never shift the page. Wide viewports use the
 * shared top-right notification stack. Narrow viewports anchor to the bottom
 * edge so the screen's top navigation and back controls stay reachable. Both
 * paths portal to <body> when needed, because onboarding may sit behind a
 * blurred, inert billing layer.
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
  const narrow = useSyncExternalStore(
    subscribeNarrowViewport,
    getNarrowViewportSnapshot,
    getNarrowViewportServerSnapshot,
  );
  const body = useDocumentBody();
  const message = state.guardianMessage;
  const notice = showNotice && NOTICE_PHASES.has(state.phase);
  if (!message && !notice) return null;

  const content = (
    <>
      {message ? <GuardianHelpCard key={message.id} message={message} onResolved={onResolved} /> : null}
      {notice ? <GuardianNotice /> : null}
    </>
  );
  if (!narrow) return <ShellNotificationPortal>{content}</ShellNotificationPortal>;
  if (!body) return null;
  return createPortal(
    <div
      data-testid="guardian-bottom-slot"
      data-placement="bottom"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] flex flex-col items-center gap-2"
      style={{ zIndex: SHELL_Z_INDEX.notifications }}
    >
      {content}
    </div>,
    body,
  );
}
