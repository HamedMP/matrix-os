import { ChatGptUploadError, type ChatGptUploadTransport } from "@matrix-os/contracts/growth";
import { AppError } from "../../../../../shared/app-error";
import type { ApiClient } from "../../../lib/api";

/** Gateway refusals keep their stable code: the desktop client exposes the status, so map it back. */
const STATUS_CODES: Record<number, string> = {
  400: "import_invalid_archive", 401: "unauthorized", 404: "not_found", 413: "import_too_large", 429: "busy", 507: "import_disk_full",
};

function toUploadError(error: unknown): ChatGptUploadError {
  if (error instanceof ChatGptUploadError) return error;
  const status = error instanceof AppError ? error.httpStatus : undefined;
  return new ChatGptUploadError(status !== undefined ? STATUS_CODES[status] ?? "unavailable" : "unavailable");
}

/** Spec 2793 D2 on Electron Desktop: the shared upload flow over the authenticated desktop API client. */
export function createDesktopChatGptUploadTransport(api: ApiClient): ChatGptUploadTransport {
  return {
    async json(method, path, body) {
      try {
        const result = method === "GET" ? await api.get<unknown>(path, { timeoutMs: 15_000 })
          : method === "POST" ? await api.post<unknown>(path, body ?? {}, { timeoutMs: 120_000 })
          : await api.delete<unknown>(path, undefined, { timeoutMs: 15_000 });
        return result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : {};
      } catch (error: unknown) {
        throw toUploadError(error);
      }
    },
    async putPart(path, bytes) {
      try {
        await api.putBytes<unknown>(path, bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart]), { "content-type": "application/octet-stream" }, { timeoutMs: 120_000 });
      } catch (error: unknown) {
        throw toUploadError(error);
      }
    },
  };
}
