import type { ReactNode } from "react";
import type { Ws9BrowserPreviewSource } from "@matrix-os/ui/files-explorer";
import EmbedHost from "../embeds/EmbedHost";
import { useBrowserNavigation } from "../../stores/browser-navigation";
import { useTabs } from "../../stores/tabs";

/**
 * B-14 (Figma 3b.15) on Electron Desktop: the Studio right panel's Browser preview source. WS-3 registers the
 * tab with `createWs9RightPanelTabs({ computerFor, browserPreview: createDesktopBrowserPreviewSource(...) })`
 * and supplies `ports` (`studioPortsFor`); WS-15 may pass its local simulator.
 */
export function createDesktopBrowserPreviewSource(options: {
  ports: Ws9BrowserPreviewSource["ports"];
  renderLocalSimulator?: Ws9BrowserPreviewSource["renderLocalSimulator"];
}): Ws9BrowserPreviewSource {
  return {
    ports: options.ports,
    renderPage(context, url): ReactNode {
      const computerId = context.computerId;
      // A Matrix computer's dev server loads through that computer, exactly as the routed Browser loads it.
      if (computerId?.startsWith("computer:")) return <EmbedHost kind="browser" url={url} route={computerId.slice("computer:".length)} active />;
      // There is no browser route to an SSH computer yet; loading this computer's localhost would show the wrong page.
      if (computerId?.startsWith("ssh:")) return <p className="p-4 text-sm">Studio can't preview pages on SSH computers yet. Open this port from a terminal on that computer.</p>;
      return <EmbedHost kind="browser" url={url} active />;
    },
    onPromote(_context, url) {
      // ⌘↵: the full Browser opens at the preview's URL (the same hand-off as Help and Chat links).
      if (useBrowserNavigation.getState().request(url) !== null) useTabs.getState().openTab({ kind: "browser", title: "Browser" });
    },
    ...(options.renderLocalSimulator ? { renderLocalSimulator: options.renderLocalSimulator } : {}),
  };
}
