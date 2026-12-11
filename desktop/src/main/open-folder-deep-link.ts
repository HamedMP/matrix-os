import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { OPEN_FOLDER_DEEP_LINK_INVOKE, parseOpenFolderDeepLink, type OpenFolderDeepLink } from "../shared/open-folder-deep-link-ipc";

/** Use the same native home on every request and check actual paths after resolving symlinks. */
async function localFolderPath(home: string, absolute: string): Promise<string | null> {
  if (!isAbsolute(absolute)) return null;
  try {
    const [root, folder] = await Promise.all([realpath(home), realpath(absolute)]);
    const path = relative(root, folder).split(sep).join("/");
    return isHomeRelativeFolderPath(path) && !isAbsolute(path) && (await stat(folder)).isDirectory() ? path : null;
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES" && code !== "EPERM" && code !== "ELOOP") {
      console.warn("[open-folder] local folder resolution failed", error instanceof Error ? error.name : "UnknownError");
    }
    return null;
  }
}

/** `deeplink:take-open-folder`: the main renderer pulls a link that arrived before it listened. Main window only. */
export function registerOpenFolderDeepLinkIpc(ipc: {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void;
}, options: { isMainWindowSender(event: unknown): boolean; take(): OpenFolderDeepLink | null; home(): string; chooseFolder(): Promise<string | null> }): void {
  ipc.handle("deeplink:take-open-folder", async (event, payload) => {
    if (!OPEN_FOLDER_DEEP_LINK_INVOKE["deeplink:take-open-folder"].request.safeParse(payload ?? {}).success
      || !options.isMainWindowSender(event)) throw new Error("invalid request");
    return { link: options.take() };
  });
  let picking = false;
  ipc.handle("studio:pick-local-project-folder", async (event, payload) => {
    const request = OPEN_FOLDER_DEEP_LINK_INVOKE["studio:pick-local-project-folder"].request;
    if (!options.isMainWindowSender(event) || !request.safeParse(payload).success) throw new Error("invalid request");
    if (picking) return { status: "unavailable" };
    picking = true;
    try {
      const folder = await options.chooseFolder();
      if (!options.isMainWindowSender(event)) return { status: "unavailable" };
      if (!folder) return { status: "cancelled" };
      const path = await localFolderPath(options.home(), folder);
      return path !== null && options.isMainWindowSender(event) ? { status: "selected", path } : { status: "unavailable" };
    } catch (error: unknown) {
      console.warn("[open-folder] folder picker could not open", error instanceof Error ? error.name : "UnknownError");
      return { status: "unavailable" };
    } finally { picking = false; }
  });
  ipc.handle("deeplink:resolve-open-folder", async (event, payload) => {
    const parsed = OPEN_FOLDER_DEEP_LINK_INVOKE["deeplink:resolve-open-folder"].request.safeParse(payload);
    if (!options.isMainWindowSender(event) || !parsed.success) throw new Error("invalid request");
    return { path: await localFolderPath(options.home(), parsed.data.path) };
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
