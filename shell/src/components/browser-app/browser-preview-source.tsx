"use client";

import type { ReactNode } from "react";
import type { StudioComputerId } from "@matrix-os/contracts/studio";
import type { Ws9BrowserPreviewSource } from "@matrix-os/ui/files-explorer";
import { studioHost } from "@matrix-os/ui/studio";
import { RemoteBrowserView } from "../RemoteBrowserView";

/** This computer, when the panel has none selected (Web serves one computer per page). */
const THIS_COMPUTER = "computer:primary";

/**
 * B-14 (Figma 3b.15) on Web Desktop and Web Canvas: the Studio right panel's Browser preview source. Web can't
 * route a page per tab (PE-1), so the preview is the computer's streamed Chrome, and ⌘↵ opens the streamed
 * Browser tab on that computer; the URL is opened from inside the stream. WS-3 registers the tab with
 * `createWs9RightPanelTabs({ computerFor, browserPreview: createWebBrowserPreviewSource({ ports }) })`.
 */
export function createWebBrowserPreviewSource(options: { ports: Ws9BrowserPreviewSource["ports"] }): Ws9BrowserPreviewSource {
  return {
    ports: options.ports,
    renderPage(): ReactNode {
      // Under the preview's own toolbar (3b.15): no second Browser header.
      return <RemoteBrowserView surface="browser" active chrome="embedded" />;
    },
    onPromote(context) {
      studioHost.host.openTab({ kind: "builtin", computerId: (context.computerId ?? THIS_COMPUTER) as StudioComputerId, path: "__browser__" }, { title: "Browser" });
    },
  };
}
