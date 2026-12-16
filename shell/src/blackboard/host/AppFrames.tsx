"use client";

/**
 * The host's app renderer for `app.window` and `app.live` (spec 2797 →
 * Owner-made blocks; AGENTS.md → Shell App Data Contract). Apps in a view run
 * exactly as they do on the Desktop: `AppViewer` with the canonical
 * `matrix-app:<slug>` path, in its sandboxed srcdoc frame with the
 * `window.MatrixOS` bridge. The blocks never build a frame themselves.
 */
import type { ReactNode } from "react";
import { AppFrameProvider, type AppFrameRequest } from "@matrix-os/blocks";
import { AppViewer } from "@/components/AppViewer";

function renderApp({ slug }: AppFrameRequest): ReactNode {
  return <AppViewer path={`matrix-app:${slug}`} />;
}

export function HostAppFrames({ children }: { children: ReactNode }) {
  return <AppFrameProvider render={renderApp}>{children}</AppFrameProvider>;
}
