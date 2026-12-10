import { OPEN_FOLDER_DEEP_LINK_INVOKE, parseOpenFolderDeepLink, type OpenFolderDeepLink } from "../shared/open-folder-deep-link-ipc";

/** `deeplink:take-open-folder`: the main renderer pulls a link that arrived before it listened. Main window only. */
export function registerOpenFolderDeepLinkIpc(ipc: {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void;
}, options: { isMainWindowSender(event: unknown): boolean; take(): OpenFolderDeepLink | null }): void {
  ipc.handle("deeplink:take-open-folder", async (event, payload) => {
    if (!OPEN_FOLDER_DEEP_LINK_INVOKE["deeplink:take-open-folder"].request.safeParse(payload ?? {}).success
      || !options.isMainWindowSender(event)) throw new Error("invalid request");
    return { link: options.take() };
  });
}

/**
 * Routes `matrixos://open?computer=local&path=…` (ENG-758 `matrix open`) to the main renderer, which shows the folder
 * in Files. An invalid link is delivered too, so the renderer can say so; it never navigates.
 *
 * Delivery follows the renderer like shared-app links: the renderer subscribes and then takes any held link, so after
 * its first take every link is sent at once. Until then (and again after a reload or crash) one link is held.
 */
export function createOpenFolderDeepLinks(options: {
  schemes: readonly string[];
  /** Sends the event to the main renderer; false when there is no live main window. */
  send: (link: OpenFolderDeepLink) => boolean;
}) {
  let pending: OpenFolderDeepLink | null = null;
  let listening = false;
  return {
    /** True when `url` was an open-folder link (sent or held); false for other deep links. */
    handle(url: string): boolean {
      const link = parseOpenFolderDeepLink(url, options.schemes);
      if (!link) return false;
      pending = listening && options.send(link) ? null : link;
      return true;
    },
    /** The renderer is subscribed once it takes: later links are sent directly. */
    take(): OpenFolderDeepLink | null {
      listening = true;
      const link = pending;
      pending = null;
      return link;
    },
    /** The main renderer reloaded, crashed or closed: hold links until it takes again. */
    rendererReset(): void {
      listening = false;
    },
  };
}
