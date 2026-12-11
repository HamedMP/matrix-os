import { z } from "zod/v4";
import type { ComputerRequestInit } from "@matrix-os/ui/computers";
import { safeHomeRelativeFolder } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "./gateway";

// The New project dialog this file served is retired (Hamed 14:4x: projects are folders); what remains is the sidebar's
// inline New folder over the exclusive POST /api/projects/mkdir. Cloning lives in web-clone-folder.ts.
const CREATE_TIMEOUT_MS = 30_000;

const ErrorSchema = z.object({
  error: z.union([z.string().max(64), z.object({ code: z.string().max(64) })]),
});

async function errorCode(response: Response): Promise<string | null> {
  try {
    const parsed = ErrorSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    return typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code;
  } catch (error: unknown) {
    console.warn("[studio] new project error body unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}


const FolderSchema = z.object({ path: z.string().min(1).max(4096) });

/**
 * The sidebar's inline New folder (slice 1d) on this computer: the same exclusive `POST /api/projects/mkdir` New project
 * uses, under `parent` ("" = the route's default ~/projects). Resolves to the canonical home-relative folder, or the
 * route's error code ("offline" when unreachable, null when unknown); never the server's message.
 */
export async function createWebFolder(
  input: { name: string; parent: string; requestId: string },
  signal: AbortSignal,
  options: { gatewayUrl?: string; fetchImpl?: typeof fetch; request?: (path: string, init: ComputerRequestInit) => Promise<Response | null> } = {},
): Promise<{ ok: true; folder: string } | { ok: false; code: string | null }> {
  const path = "/api/projects/mkdir";
  const body = { name: input.name, ...(input.parent ? { parent: input.parent } : {}), clientRequestId: input.requestId };
  let response: Response | null;
  try {
    response = options.request
      ? await options.request(path, { method: "POST", body, signal, timeoutMs: CREATE_TIMEOUT_MS })
      : await (options.fetchImpl ?? fetch)(`${options.gatewayUrl ?? getGatewayUrl()}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(CREATE_TIMEOUT_MS)]),
      });
  } catch (error: unknown) {
    console.warn("[studio] new folder request failed", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, code: "offline" };
  }
  if (!response) return { ok: false, code: "other_computer" };
  if (!response.ok) {
    const code = await errorCode(response);
    console.warn("[studio] new folder refused", response.status, code ?? "unknown");
    return { ok: false, code };
  }
  const parsed = FolderSchema.safeParse(await response.json().catch((error: unknown) => {
    console.warn("[studio] new folder answer unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }));
  const folder = parsed.success ? safeHomeRelativeFolder(parsed.data.path) : null;
  if (!folder) console.warn("[studio] new folder answer missing a canonical folder");
  return folder ? { ok: true, folder } : { ok: false, code: null };
}
