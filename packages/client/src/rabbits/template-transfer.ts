import { CanonicalChatRequestIdSchema } from "@matrix-os/contracts";
import {
  HatchDraftResponseSchema, RABBIT_TEMPLATE_MAX_BYTES, RabbitIdSchema, RabbitTemplateImportLinkInputSchema,
  RabbitTemplatePublishInputSchema, RabbitTemplatePublishResponseSchema, RabbitTemplateVersionSchema,
} from "@matrix-os/contracts/rabbits";
import { z } from "zod/v4";
import { MatrixClientError, type ClientErrorCode } from "../errors.js";
import type { StudioRequest } from "../studio/schedule-gateways.js";
import { callTimeout, type CallOptions } from "../transport.js";

// A wire version can use the whole template limit; publish adds link metadata.
const MAX_RESPONSE_BYTES = RABBIT_TEMPLATE_MAX_BYTES + 2 * 1024;
const FILE_IMPORT_INPUT = z.strictObject({ clientRequestId: CanonicalChatRequestIdSchema, file: z.instanceof(Blob) });
const IMPORT_REPLY = HatchDraftResponseSchema.refine(({ draft }) => draft.source === "import");
const ERROR_BY_STATUS: Partial<Record<number, ClientErrorCode>> = {
  400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 409: "conflict", 413: "too_large", 429: "busy",
};

function parse<T>(schema: z.ZodType<T>, value: unknown, code: "invalid_request" | "unavailable"): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new MatrixClientError(code);
  return result.data;
}

function cancelBody(body: ReadableStream | ReadableStreamDefaultReader | null) {
  void body?.cancel().catch((error: unknown) => {
    console.warn("[rabbit-template] Could not cancel response", error instanceof Error ? error.name : typeof error);
  });
}

function send(request: StudioRequest, path: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
  const { signal } = init;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return request(path, init);
    }).then((response) => {
      if (signal.aborted) cancelBody(response.body);
      else resolve(response);
    }, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new MatrixClientError("unavailable");
  const stopReading = () => cancelBody(reader);
  signal.addEventListener("abort", stopReading, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let bytes = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      signal.throwIfAborted();
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new MatrixClientError("too_large");
      parts.push(decoder.decode(chunk.value, { stream: true }));
    }
    signal.throwIfAborted();
    parts.push(decoder.decode());
    return JSON.parse(parts.join("")) as unknown;
  } catch (error: unknown) {
    if (!signal.aborted) stopReading();
    throw error;
  } finally {
    signal.removeEventListener("abort", stopReading);
    reader.releaseLock();
  }
}

function jsonPost(input: object): RequestInit {
  return { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } };
}

/**
 * First-party transfer routes. The host binds `request` to its authenticated selected computer
 * and forwards the request signal so cancellation also covers the wait for headers.
 * Transfer input never selects an actor or a computer, and the platform supplies session proof.
 */
export function createRabbitTemplateTransferClient(request: StudioRequest) {
  async function call<T>(path: string, init: RequestInit, output: z.ZodType<T>, options: CallOptions = {}): Promise<T> {
    const deadline = AbortSignal.timeout(callTimeout(options.timeoutMs));
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    try {
      signal.throwIfAborted();
      const response = await send(request, path, { ...init, headers, signal, redirect: "error", cache: "no-store" });
      if (signal.aborted || !response.ok) {
        cancelBody(response.body);
        signal.throwIfAborted();
        throw new MatrixClientError(ERROR_BY_STATUS[response.status] ?? "unavailable");
      }
      try {
        return parse(output, await readJson(response, signal), "unavailable");
      } catch (error: unknown) {
        if (error instanceof MatrixClientError) throw error;
        signal.throwIfAborted();
        throw new MatrixClientError("unavailable");
      }
    } catch (error: unknown) {
      options.signal?.throwIfAborted();
      if (deadline.aborted) throw new MatrixClientError("timeout");
      if (error instanceof MatrixClientError) throw error;
      throw new MatrixClientError("offline");
    }
  }

  const templatePath = (rabbitId: string) => `/api/rabbits/${parse(RabbitIdSchema, rabbitId, "invalid_request")}/template`;
  return {
    async exportTemplate(rabbitId: string, options?: CallOptions) {
      return call(templatePath(rabbitId), { method: "GET" }, RabbitTemplateVersionSchema, options);
    },
    async publish(rabbitId: string, input: z.input<typeof RabbitTemplatePublishInputSchema>, options?: CallOptions) {
      const publishInput = parse(RabbitTemplatePublishInputSchema, input, "invalid_request");
      const { link } = await call(`${templatePath(rabbitId)}/publish`, jsonPost(publishInput), RabbitTemplatePublishResponseSchema, options);
      return link;
    },
    async importFile(input: z.input<typeof FILE_IMPORT_INPUT>, options?: CallOptions) {
      const { clientRequestId, file } = parse(FILE_IMPORT_INPUT, input, "invalid_request");
      if (file.size === 0) throw new MatrixClientError("invalid_request");
      if (file.size > RABBIT_TEMPLATE_MAX_BYTES) throw new MatrixClientError("too_large");
      const query = new URLSearchParams({ clientRequestId });
      const { draft } = await call(`/api/rabbits/templates/import-file?${query}`, {
        method: "POST", body: file, headers: { "content-type": "application/octet-stream" },
      }, IMPORT_REPLY, options);
      return draft;
    },
    async importLink(input: z.input<typeof RabbitTemplateImportLinkInputSchema>, options?: CallOptions) {
      const linkInput = parse(RabbitTemplateImportLinkInputSchema, input, "invalid_request");
      const { draft } = await call("/api/rabbits/templates/import-link", jsonPost(linkInput), IMPORT_REPLY, options);
      return draft;
    },
  };
}

export type RabbitTemplateTransferClient = ReturnType<typeof createRabbitTemplateTransferClient>;
