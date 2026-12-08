"use client";

import { createContext, useContext, type PointerEvent as ReactPointerEvent, type ReactNode, type MouseEvent as ReactMouseEvent } from "react";

/**
 * A Desktop window's own controls, offered to an app that draws its chrome itself (spec 2787 D-13:
 * one set of traffic lights per window). Files puts them in its tabs row (Figma 36.1); the window
 * host then leaves out its own header. Electron and Web Desktop provide it.
 */
export interface WindowChrome {
  /** The window's traffic lights. */
  controls: ReactNode;
  /** Applied to the app's empty chrome space, so it drags (and double-click zooms) the window. */
  dragHandlers?: {
    onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
    onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  };
  /**
   * Called by the app while it draws the controls; returns the release. The host leaves out its own
   * header only while claimed, so an app that never draws them keeps the window's own header.
   */
  claim?: () => () => void;
}

const WindowChromeContext = createContext<WindowChrome | null>(null);

export const WindowChromeProvider = WindowChromeContext.Provider;

/** The enclosing window's chrome, or null outside a Desktop window (Studio tab, panel, test). */
export function useWindowChrome(): WindowChrome | null {
  return useContext(WindowChromeContext);
}
