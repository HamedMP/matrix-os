import { createBrainClient, type BrainClient, type BrainFetch } from "@matrix-os/ui/brain";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { matrixClientFor } from "../../lib/matrix-client";

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function errorResponse(error: unknown): Response {
  if (error instanceof AppError && typeof error.httpStatus === "number") {
    return json({ error: "Brain request failed", code: error.detail }, error.httpStatus);
  }
  throw error;
}

/**
 * Electron's Brain client over the authenticated ApiClient. ApiClient throws on non-2xx, so its
 * errors are turned back into status + allowlisted code, and a 409 save reads the note as it is now.
 */
export function createDesktopBrainClient(api: ApiClient): BrainClient {
  const fetch: BrainFetch = async (path, init) => {
    const options = init.signal ? { signal: init.signal } : undefined;
    const body: unknown = init.body === undefined ? undefined : JSON.parse(init.body);
    try {
      switch (init.method) {
        case "GET": return json(await api.get<unknown>(path, options), 200);
        case "PUT": return json(await api.put<unknown>(path, body, options), 200);
        case "POST": return json(await api.post<unknown>(path, body, options), 200);
        case "DELETE": return json(await api.delete<unknown>(path, undefined, options), 200);
        default: throw new Error("unsupported_method");
      }
    } catch (error: unknown) {
      if (init.method === "PUT" && error instanceof AppError && error.httpStatus === 409) {
        const notePath = (body as { path?: unknown } | undefined)?.path;
        let current: unknown = null;
        if (typeof notePath === "string") {
          try {
            current = await api.get<unknown>(`/api/brain/notes?path=${encodeURIComponent(notePath)}`, options);
          } catch (readError: unknown) {
            if (!(readError instanceof AppError && readError.httpStatus === 404)) throw readError;
          }
        }
        return json({ error: "Brain request failed", code: "conflict", current }, 409);
      }
      return errorResponse(error);
    }
  };
  return createBrainClient({
    fetch,
    onboardingEntities: matrixClientFor(api).brain.entities,
    openStream: (path, signal) => api.openStream(path, { accept: "text/event-stream", signal, timeoutMs: 30 * 60_000 }),
  });
}
