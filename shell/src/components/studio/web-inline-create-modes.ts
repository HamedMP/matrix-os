import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { createFolderInlineMode, createTerminalInlineMode, openFolderPage, type InlineCreateModes, type SpacePageCreateAction, type StudioSpaceLinkedFolder } from "@matrix-os/ui/studio";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { getGatewayUrl } from "@/lib/gateway";
import { createStudioFolder } from "@/lib/studio-terminal-host";
import { createWebGitUrlMode } from "@/lib/web-clone-folder";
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

/** Project writes from a persisted Space link use the gateway of this exact Web document. */
export function createWebSpaceFolderAction(folder: StudioSpaceLinkedFolder, computerId: string, computerLabel: string, isScopeCurrent: () => boolean): SpacePageCreateAction | undefined {
  if (typeof window === "undefined" || folder.computer.kind !== "runtime" || !folder.path || !isHomeRelativeFolderPath(folder.path)) return;
  const { runtimeSlot } = folder.computer;
  const gatewayUrl = getGatewayUrl();
  const current = () => currentDocumentSlot() === runtimeSlot && getGatewayUrl() === gatewayUrl && isScopeCurrent();
  if (!current() || (runtimeSlot !== "primary" && !gatewayUrl.endsWith(`/~runtime/${runtimeSlot}`))) return;
  return {
    bindingKey: JSON.stringify([gatewayUrl, runtimeSlot, folder.path]),
    place: { computerId, parentFolder: folder.path },
    computerLabel,
    mode: createFolderInlineMode({
      mkdir: async (input, signal) => {
        if (!current() || input.computerId !== computerId || input.parentFolder !== folder.path) return { ok: false, code: "other_computer" };
        return createStudioFolder({ name: input.name, parent: folder.path, requestId: input.requestId }, signal, { gatewayUrl });
      },
      onCreated: ({ folder: path }) => { if (current()) openFolderPage({ computerId, path }); },
    }),
  };
}
