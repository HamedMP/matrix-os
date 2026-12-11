import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { computerBindingKey } from "@matrix-os/ui/computers";
import { createFolderInlineMode, createTerminalInlineMode, openFolderPage, type InlineCreateModes, type SpacePageCreateAction, type StudioSpaceLinkedFolder } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { createStudioFolder } from "@/lib/studio-terminal-host";
import { createWebGitUrlMode } from "@/lib/web-clone-folder";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { openWebCreatedFolder } from "./web-folder-create-navigation";
import { openWebTerminalInFolder } from "./use-web-studio-terminals";

/**
 * Web's modes for the sidebar's inline create row (slice 1d, Figma 99.2), in picker order: Folder (the exclusive mkdir
 * New project uses; home lands in ~/projects, the route's default; the new folder's page opens), Terminal (a terminal
 * tab started in the folder) and fid-team's From a Git URL (clone-folder). Web reaches only its own computer. No Chat
 * or Agent mode: no Web create path takes a folder yet.
 */
export function webInlineCreateModes(thisComputerId: string, thisComputerName: string): InlineCreateModes {
  return [
    createFolderInlineMode({
      homeParent: "projects",
      mkdir: async (input, signal) => (input.computerId === thisComputerId
        ? createStudioFolder({ name: input.name, parent: input.parentFolder, requestId: input.requestId }, signal)
        : { ok: false, code: "other_computer" }),
      onCreated: ({ computerId, folder }) => openFolderPage({ computerId, path: folder }),
    }),
    createTerminalInlineMode({
      open: async (input) => input.computerId === thisComputerId && openWebTerminalInFolder(input.folder, input.name),
    }),
    createWebGitUrlMode({ thisComputerId, thisComputerName }),
  ];
}

/** A persisted Space link can write only through its verified hosted runtime. */
export function createWebSpaceFolderAction(folder: StudioSpaceLinkedFolder, { binding, ownerId, computerId, computerLabel }: {
  binding: HostedWebTerminalBinding | null;
  ownerId: string | null | undefined;
  computerId: string;
  computerLabel: string;
}, isScopeCurrent: () => boolean): SpacePageCreateAction | undefined {
  if (!binding || binding.kind !== "hosted" || !ownerId || binding.target.ownerId !== ownerId
    || folder.computer.kind !== "runtime" || folder.computer.runtimeSlot !== binding.target.runtimeSlot
    || !folder.path || !isHomeRelativeFolderPath(folder.path)) return;
  const current = () => !binding.signal.aborted && getGatewayUrl() === binding.documentGatewayUrl && isScopeCurrent();
  if (!current()) return;
  return {
    bindingKey: JSON.stringify([computerBindingKey(binding), computerId, folder.path]),
    place: { computerId, parentFolder: folder.path },
    computerLabel,
    mode: createFolderInlineMode({
      mkdir: async (input, signal) => {
        if (!current() || input.computerId !== computerId || input.parentFolder !== folder.path) return { ok: false, code: "other_computer" };
        const result = await createStudioFolder({ name: input.name, parent: folder.path, requestId: input.requestId }, signal, {
          request: (path, init) => binding.requestWhen(path, init, current),
        });
        if (result.ok) await openWebCreatedFolder({ binding, computerId, path: result.folder, signal, isScopeCurrent });
        return result;
      },
    }),
  };
}
