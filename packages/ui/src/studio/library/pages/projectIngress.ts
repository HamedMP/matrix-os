import { isHomeRelativeFolderPath, type StudioComputerId } from "@matrix-os/contracts/studio";
import { parseFolderPathInput, folderBrowserError } from "../../folder-browser/folder-browser-directory.js";
import type { StudioFolderBrowserHost } from "../../folder-browser/folder-browser-host.js";
import { folderCreateErrorMessage } from "../../shell/inline-create-modes.js";
import { destinationPath, type ProjectLocation } from "./projectOpen.js";

interface RegisteredFolder { key: string; path: string; opened: boolean }
export interface PreparedLocation extends ProjectLocation { parent: string }
type IngressResult = { error: string } | { first: ProjectLocation };
type RequestId = (input: { url: string; name: string; computerId: StudioComputerId; parentFolder: string }) => string;

async function canonicalFolder(input: string, normalize: ((path: string, signal: AbortSignal) => string | null | Promise<string | null>) | undefined, signal: AbortSignal) {
  const relative = parseFolderPathInput(destinationPath("~", input));
  const canonical = relative?.startsWith("/") ? await normalize?.(relative, signal) : relative;
  return isHomeRelativeFolderPath(canonical) ? canonical : undefined;
}

export function projectIngress() {
  let saved: RegisteredFolder[] = [];
  return async ({ host, locations, title, registerExisting, observer, folderRequestId }: {
    host: StudioFolderBrowserHost; locations: readonly PreparedLocation[]; title: string; registerExisting: boolean;
    observer: AbortSignal; folderRequestId: RequestId;
  }): Promise<IngressResult> => {
    let first: ProjectLocation | undefined;
    for (const location of locations) {
      const { computerId, path } = location;
      const source = host.bindingFor(computerId);
      const binding = source?.onChoose?.() ?? source;
      if (!binding?.openProject) return { error: "Project folders are unavailable on this computer." };
      const signal = AbortSignal.any([observer, binding.signal, AbortSignal.timeout(20_000)]);
      signal.throwIfAborted();
      const key = JSON.stringify([binding.key, computerId, path, registerExisting]);
      let folder = saved.find((entry) => entry.key === key);
      if (!folder) {
        const input = registerExisting ? path : location.parent;
        const canonical = await canonicalFolder(input, binding.normalizeAbsolutePath, signal);
        if (canonical === undefined) return { error: "Choose a folder on this computer." };
        let folderPath = canonical;
        if (!registerExisting) {
          const mkdir = binding.createFolderFor?.(canonical);
          if (!mkdir) return { error: "Folder creation is unavailable here. Choose an existing folder." };
          const requestId = folderRequestId({ url: "mkdir", computerId, parentFolder: canonical, name: title });
          const result = await mkdir({ computerId, parentFolder: canonical, name: title, requestId }, signal);
          if (!result.ok) return { error: folderCreateErrorMessage(result.code) };
          if (!result.folder || !isHomeRelativeFolderPath(result.folder)) return { error: "Couldn’t open the new project folder." };
          folderPath = result.folder;
        }
        folder = { key, path: folderPath, opened: false };
        saved = [...saved.slice(-99), folder];
      }
      if (!folder.opened) {
        const result = await binding.openProject(folder.path, signal);
        if (result.status === "error") return { error: folderBrowserError(result.code) };
        folder.opened = true;
      }
      first ??= { computerId, path: folder.path };
    }
    return first ? { first } : { error: "Choose a folder on a connected computer." };
  };
}
