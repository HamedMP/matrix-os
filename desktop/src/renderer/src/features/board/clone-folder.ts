import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { cloneFolderErrorMessage, createCloneRequestIds, createGitUrlInlineMode, safeHomeRelativeFolder, type InlineCreateMode } from "@matrix-os/ui/studio";
import type { ApiClient } from "../../lib/api";
import { AppError } from "../../lib/errors";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";

// The gateway bounds a clone at five minutes; waiting slightly longer lets its own timeout error win.
const CLONE_TIMEOUT_MS = 310_000;
const NOT_HERE = "Cloning here isn't available yet. Use a Matrix computer.";

/** The client for a Matrix computer's row: this computer's api, or another computer's through its runtime slot. */
function clientFor(computerId: string): ApiClient | null {
  const { api, runtimeSlot } = useConnection.getState();
  if (!api) return null;
  if (computerId === studioComputerIdForSlot(runtimeSlot ?? "primary")) return api;
  const slot = useRuntimeComputers.getState().computers.find((computer) => studioComputerIdForSlot(computer.runtimeSlot) === computerId)?.runtimeSlot;
  return slot ? api.forRuntime(slot) : null;
}

/**
 * Electron's "Open folder… › From a Git URL" mode for the inline create row: WS-4's POST /api/projects/clone-folder on
 * the computer whose row opened it, returning the canonical home-relative folder (no projectId).
 */
export function createDesktopGitUrlMode(): InlineCreateMode {
  const requestId = createCloneRequestIds("req_desktop_clone_folder_");
  return createGitUrlInlineMode({
    async clone(input, signal) {
      const client = clientFor(input.computerId);
      if (!client) return { ok: false, message: NOT_HERE };
      try {
        const body = await client.post<{ folder?: unknown }>(
          "/api/projects/clone-folder",
          { url: input.url, parentFolder: input.parentFolder, name: input.name, clientRequestId: requestId(input) },
          { timeoutMs: CLONE_TIMEOUT_MS, signal },
        );
        const folder = typeof body.folder === "string" ? safeHomeRelativeFolder(body.folder) : null;
        if (folder) return { ok: true, folder };
        console.warn("[studio] clone-folder answer missing a canonical folder");
        return { ok: false, message: cloneFolderErrorMessage(null) };
      } catch (error: unknown) {
        console.warn("[studio] clone-folder failed:", error instanceof AppError ? error.category : error instanceof Error ? error.name : "UnknownError");
        if (error instanceof AppError && (error.category === "offline" || error.category === "timeout")) {
          return { ok: false, message: "Couldn't reach that computer. Check the connection and try again." };
        }
        return { ok: false, message: cloneFolderErrorMessage(error instanceof AppError ? error.detail ?? null : null) };
      }
    },
  });
}
