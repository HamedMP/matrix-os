import React, { type ReactNode } from "react";
import { currentNavigatorPlatform, desktopPlatform } from "../../lib/desktop-platform";
/** Clears the hidden-titlebar macOS window buttons drawn at trafficLightPosition { x: 14, y: 13 }. */
export const MAC_TRAFFIC_LIGHT_INSET_PX = 80;
/** index.css class that clears the Windows titleBarOverlay caption buttons on the right. */
export const WINDOWS_CAPTION_INSET_CLASS = "status-banner-windows";
/** Slim top-of-window identity strip shared by preview-pair and dev-run banners. */
/** `fullText` is the untruncated banner text, shown as a hover tooltip when the single line is cut off. */
export function StatusBanner({ children, fullText, inline, platform = currentNavigatorPlatform() }: {
  children: ReactNode; fullText: string; inline?: boolean; platform?: string;
}) {
  if (inline) return <div role="status" data-status-banner="" title={fullText} className="titlebar-drag min-w-0 truncate px-2 text-xs text-muted-foreground">
    {children}
  </div>;
  const kind = desktopPlatform(platform);
  const paddingLeft = kind === "mac" ? MAC_TRAFFIC_LIGHT_INSET_PX : undefined;
  const insetClass = kind === "windows" ? ` ${WINDOWS_CAPTION_INSET_CLASS}` : "";
  return <div role="status" data-status-banner="" title={fullText} className={`titlebar-drag shrink-0 truncate border-b px-4 py-2 text-right text-xs${insetClass}`} style={{ paddingLeft, borderColor: "var(--border-default)", background: "var(--bg-overlay)", color: "var(--text-primary)" }}>
    {children}
  </div>;
}
