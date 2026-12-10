import { z } from "zod/v4";
import { cloneFolderErrorMessage, createCloneRequestIds, createGitUrlInlineMode, safeHomeRelativeFolder, type InlineCreateMode } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "./gateway";

// The gateway bounds a clone at five minutes; waiting slightly longer lets its own timeout error win.
const CLONE_TIMEOUT_MS = 310_000;
const ErrorSchema = z.object({ error: z.union([z.string().max(64), z.object({ code: z.string().max(64) })]) });
const FolderSchema = z.object({ folder: z.string().max(4096) });

async function errorCode(response: Response): Promise<string | null> {
  try {
    const parsed = ErrorSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    return typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code;
  } catch (error: unknown) {
    console.warn("[studio] clone-folder error body unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/**
 * Web's "Open folder… › From a Git URL" mode for the inline create row: WS-4's POST /api/projects/clone-folder on this
 * computer, returning the canonical home-relative folder (no projectId). Web reaches only its own computer.
 */
export function createWebGitUrlMode(options: { thisComputerId: string; thisComputerName?: string; gatewayUrl?: string; fetchImpl?: typeof fetch }): InlineCreateMode {
  const requestId = createCloneRequestIds("req_web_clone_folder_");
  return createGitUrlInlineMode({
    async clone(input, signal) {
      if (input.computerId !== options.thisComputerId) {
        return { ok: false, message: `From the web, clones go on ${options.thisComputerName ?? "this computer"} for now.` };
      }
      const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
      const fetchImpl = options.fetchImpl ?? fetch;
      let response: Response;
      try {
        response = await fetchImpl(`${gatewayUrl}/api/projects/clone-folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: input.url, parentFolder: input.parentFolder, name: input.name, clientRequestId: requestId(input) }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(CLONE_TIMEOUT_MS)]),
        });
      } catch (error: unknown) {
        console.warn("[studio] clone-folder request failed", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, message: "Couldn't reach your Matrix computer. Check the connection and try again." };
      }
      if (!response.ok) {
        const code = await errorCode(response);
        console.warn("[studio] clone-folder refused", response.status, code ?? "unknown");
        return { ok: false, message: cloneFolderErrorMessage(code) };
      }
      try {
        const parsed = FolderSchema.safeParse(await response.json());
        const folder = parsed.success ? safeHomeRelativeFolder(parsed.data.folder) : null;
        if (folder) return { ok: true, folder };
      } catch (error: unknown) {
        console.warn("[studio] clone-folder answer unreadable", error instanceof Error ? error.name : "UnknownError");
      }
      console.warn("[studio] clone-folder answer missing a canonical folder");
      return { ok: false, message: cloneFolderErrorMessage(null) };
    },
  });
}
