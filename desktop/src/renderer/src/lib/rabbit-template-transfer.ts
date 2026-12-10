import { createRabbitTemplateTransferClient, MatrixClientError } from "@matrix-os/client";
import { RABBIT_TEMPLATE_MAX_BYTES } from "@matrix-os/contracts/rabbits";
import { AppError } from "../../../shared/app-error";
import type { DesktopRequestSession } from "../../../shared/request-session";
import type { ApiClient } from "./api";

const MAX_REPLY_BYTES = RABBIT_TEMPLATE_MAX_BYTES + 2 * 1024;

/** Bind the REST adapter to the same trusted session as the host's Rabbits client. */
export function createDesktopRabbitTemplateTransferClient(api: ApiClient, session: DesktopRequestSession) {
  const selected = api.forSession(session);
  return createRabbitTemplateTransferClient(async (path, init) => {
    const signal = init?.signal ?? undefined;
    const headers = Object.fromEntries(new Headers(init?.headers));
    const options = { signal, maxBytes: MAX_REPLY_BYTES, omitErrorBody: true };
    try {
      signal?.throwIfAborted();
      const body = init?.body;
      let result: unknown;
      if (init?.method === "POST") {
        if (!(body instanceof Blob) && typeof body !== "string") throw new MatrixClientError("invalid_request");
        result = await selected.postBytes<unknown>(path, body instanceof Blob ? body : new Blob([body]), headers, options);
      } else {
        result = await selected.get<unknown>(path, { ...options, headers, cache: "no-store" });
      }
      signal?.throwIfAborted();
      return Response.json(result ?? null);
    } catch (error: unknown) {
      signal?.throwIfAborted();
      if (!(error instanceof AppError) || error.category === "offline") throw error;
      if (error.httpStatus !== undefined) return new Response(null, { status: error.httpStatus });
      if (error.category === "timeout") throw new MatrixClientError("timeout");
      if (error.cause instanceof Error && error.cause.message === "file_too_large") throw new MatrixClientError("too_large");
      throw new MatrixClientError("unavailable");
    }
  });
}
