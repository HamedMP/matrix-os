"use client";

import type { ComponentType } from "react";
import { WebMobileMatrixAgentOverlay } from "../../matrix-agent/WebMobileMatrixAgentOverlay"; // ws14 (dev composition)

/** What Web Mobile Studio hands every overlay (WS-14's rabbit + agent sheet, ...). */
export interface WebMobileOverlayProps {
  /** Opens Chat (in the classic launcher on Web Mobile today). */
  openChat: () => void;
  /** Keep fixed elements above this many px from the bottom (tab bar, before the safe area). */
  tabBarHeightPx: number;
}

export interface WebMobileOverlay {
  /** `ws<N>-<area>`, unique. */
  id: string;
  /** Gates itself on its own flag (renders nothing while off). */
  Component: ComponentType<WebMobileOverlayProps>;
}

export const WEB_MOBILE_TAB_BAR_HEIGHT_PX = 49;

/**
 * Overlays Web Mobile Studio mounts over every tab. One line per workstream,
 * additive, so a workstream can add its overlay without importing into
 * WebMobileStudio (parity with the classic MobileShell mounts).
 */
export const WEB_MOBILE_OVERLAYS: readonly WebMobileOverlay[] = [
  { id: "ws14-matrix-agent", Component: WebMobileMatrixAgentOverlay },
];

export function WebMobileOverlays({ openChat, overlays = WEB_MOBILE_OVERLAYS }: { openChat: () => void; overlays?: readonly WebMobileOverlay[] }) {
  return (
    <>
      {overlays.map(({ id, Component }) => <Component key={id} openChat={openChat} tabBarHeightPx={WEB_MOBILE_TAB_BAR_HEIGHT_PX} />)}
    </>
  );
}
