import type { ReactNode } from "react";
import { AppFrameContext, type AppFrameRenderer } from "./frame-context.js";

/**
 * Filled by the host with its sandboxed app renderer, so app.window and app.live
 * embed apps exactly as the shell does. The shell passes a renderer that draws
 * `AppViewer` for `matrix-app:<slug>` (srcdoc iframe, null origin, the
 * `window.MatrixOS` bridge); the blocks never build a frame themselves.
 */
export function AppFrameProvider({ render, children }: { render: AppFrameRenderer; children: ReactNode }) {
  return <AppFrameContext.Provider value={render}>{children}</AppFrameContext.Provider>;
}
