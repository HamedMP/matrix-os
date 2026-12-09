"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Web Studio's Chat tab subheader (Figma 3b.2 `3036:1299`, D38), the Web counterpart of Electron's
 * `SurfaceChromeContext`. The Studio host (WS-3) provides it and renders the single subheader; the Chat tab surface
 * (WS-5) publishes into it and never renders a subheader of its own, so there is one subheader, never two.
 */
export interface WebChatTabChromeSpec {
  /** "New chat" or the Chat's title. */
  title: ReactNode;
  /** "<project> · <computer>" when known; omitted otherwise. */
  context?: string;
  /** The right-side actions (for example Files, New terminal and the panel toggle), in display order. */
  rightActions?: ReactNode;
}

export interface WebChatTabChromeHost {
  /** `null` when the surface unmounts or has nothing to show. */
  setChrome(chrome: WebChatTabChromeSpec | null): void;
}

export const WebChatTabChromeContext = createContext<WebChatTabChromeHost | null>(null);

/** The host's chrome target, or null outside a Studio host (the surface then shows no subheader). */
export function useWebChatTabChromeHost(): WebChatTabChromeHost | null {
  return useContext(WebChatTabChromeContext);
}
