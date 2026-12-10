import { createElement, useEffect, useMemo, useRef } from "react";
import { createStudioSharedReauthorize, type StudioSharedAccess, type StudioSharedHost } from "./shared-access.js";
import { StudioSharedComingSoon } from "./StudioShared.js";

/** The hosts' default per-kind view until WS-5, WS-1 and fid-team supply theirs. Stable, so host values stay memoized. */
export const renderStudioSharedPlaceholder: NonNullable<StudioSharedHost["renderShared"]> = (_access, locator) => createElement(StudioSharedComingSoon, { locator });

const pendingUntilAborted = (signal: AbortSignal) => new Promise<StudioSharedAccess>((resolve) => {
  const settle = () => resolve({ status: "unavailable", reason: "offline" });
  if (signal.aborted) settle();
  else signal.addEventListener("abort", settle, { once: true });
});

/**
 * The host value both hosts memoize: `readScope` is the adapter's exact owner read (null until the host's collaboration
 * client exists; checks then wait until it does), `organizationId` the live selected organization.
 */
export function useStudioSharedHost({ readScope, organizationId, organizationReady = true, close, bindTerminalIncarnation, renderShared, renderInvitation, offlinePresentation, subscribe }: {
  readScope: ((scopeId: string, signal: AbortSignal) => Promise<unknown>) | null;
  organizationId: string | null;
  /** False while the host's membership is loading. */
  organizationReady?: boolean;
  close?: (tabId: string) => void;
  /** ENG-570: writes a terminal tab's bound incarnation into its ref. */
  bindTerminalIncarnation?: (tabId: string, incarnation: string) => void;
} & Pick<StudioSharedHost, "renderShared" | "renderInvitation" | "offlinePresentation" | "subscribe">): StudioSharedHost {
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; }, [close]);
  const bindRef = useRef(bindTerminalIncarnation);
  useEffect(() => { bindRef.current = bindTerminalIncarnation; }, [bindTerminalIncarnation]);
  const canBind = Boolean(bindTerminalIncarnation);
  const reauthorize = useMemo<StudioSharedHost["reauthorize"]>(
    () => (readScope ? createStudioSharedReauthorize(readScope) : (_locator, { signal }) => pendingUntilAborted(signal)),
    [readScope],
  );
  return useMemo(() => ({
    reauthorize,
    activeOrganizationId: () => organizationId,
    organizationReady: () => organizationReady,
    close: (tabId: string) => closeRef.current?.(tabId),
    ...(canBind ? { bindTerminalIncarnation: (tabId: string, incarnation: string) => bindRef.current?.(tabId, incarnation) } : {}),
    ...(renderShared ? { renderShared } : {}),
    ...(renderInvitation ? { renderInvitation } : {}),
    ...(offlinePresentation ? { offlinePresentation } : {}),
    ...(subscribe ? { subscribe } : {}),
  }), [reauthorize, organizationId, organizationReady, canBind, renderShared, renderInvitation, offlinePresentation, subscribe]);
}
