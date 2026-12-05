"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { useDocumentBody } from "@/components/shell-notification-host";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import type { JourneyPhase, JourneyState } from "@/hooks/useJourney";
import { GuardianHelpCard } from "./GuardianHelpCard";
import { GuardianNotice } from "./GuardianNotice";
import { GUARDIAN_BOTTOM_INSET_VAR } from "./guardian-bottom-inset";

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

function publishBottomInset(heightPx: number): void {
  document.documentElement.style.setProperty(
    GUARDIAN_BOTTOM_INSET_VAR,
    `calc(${Math.ceil(heightPx)}px + 0.75rem + env(safe-area-inset-bottom))`,
  );
}

/** Ref callback for the bottom slot: tracks its height until it unmounts. */
function trackBottomSlot(slot: HTMLDivElement | null): (() => void) | undefined {
  if (!slot) return undefined;
  publishBottomInset(slot.getBoundingClientRect().height);
  const observer = typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) publishBottomInset(entry.contentRect.height);
    })
    : null;
  observer?.observe(slot);
  return () => {
    observer?.disconnect();
    document.documentElement.style.removeProperty(GUARDIAN_BOTTOM_INSET_VAR);
  };
}

/**
 * Guardian tip card and notice for the onboarding screens. Both sit in a slot
 * fixed to the viewport, so they never shift the page. Wide viewports use the
 * shared top-right notification stack. Narrow viewports anchor to the bottom
 * edge so the screen's top navigation and back controls stay reachable. Both
 * paths portal to <body> when needed, because onboarding may sit behind a
 * blurred, inert billing layer. The bottom slot is capped at 40% of the
 * viewport and scrolls inside, so a long tip cannot cover a short screen.
 * It publishes its height as `--guardian-bottom-inset` so onboarding screens
 * can pad past it.
 *
 * Neither path renders during SSR or hydration (`useDocumentBody` and the
 * notification host are null then), which is what lets GuardianNotice read
 * localStorage in its state initializer without a hydration mismatch.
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
      ref={trackBottomSlot}
      data-testid="guardian-bottom-slot"
      data-placement="bottom"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] flex max-h-[min(40dvh,24rem)] flex-col items-center gap-2 overflow-y-auto overscroll-contain [&>*]:shrink-0"
      style={{ zIndex: SHELL_Z_INDEX.notifications }}
    >
      {content}
    </div>,
    body,
  );
}
