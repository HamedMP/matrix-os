import type { z } from "zod/v4";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  RABBIT_TEMPLATE_MAX_BYTES, RabbitTemplatePublishResponseSchema, RabbitTemplateResolveResponseSchema,
  type RabbitTemplatePublishInputSchema, type RabbitTemplateVersion,
} from "@matrix-os/contracts/rabbits";
import { SAFE_PRINCIPAL_USER_ID } from "../request-principal.js";
import { RabbitError } from "./errors.js";

const MAX_REPLY_BYTES = RABBIT_TEMPLATE_MAX_BYTES + 2 * 1024;

async function readReply(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new RabbitError("unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REPLY_BYTES) {
        await reader.cancel();
        throw new RabbitError("unavailable");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Use the existing Store machine ingress with the gateway's provisioned slot credential. */
export function createRabbitTemplateStore(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch) {
  const ownerId = env.MATRIX_CLERK_USER_ID ?? env.MATRIX_USER_ID;
  const handle = MatrixComputerHandleSchema.safeParse(env.MATRIX_HANDLE);
  const slot = MatrixComputerRuntimeSlotSchema.safeParse(env.MATRIX_RUNTIME_SLOT);
  const token = env.MATRIX_SYNC_RUNTIME_TOKEN;
  const base = URL.parse(env.PLATFORM_INTERNAL_URL ?? "");
  if (!ownerId || !SAFE_PRINCIPAL_USER_ID.test(ownerId) || !handle.success || !slot.success || !token || !base
      || (base.protocol !== "https:" && base.protocol !== "http:") || base.username || base.password) return null;
  const runtimeSlot = slot.data;
  const storeUrl = new URL(`/internal/containers/${handle.data}/store/rabbit-templates/`, base);

  async function send<S extends z.ZodType>(operation: "publish" | "resolve", body: object, schema: S) {
    const url = new URL(operation, storeUrl);
    url.searchParams.set("runtimeSlot", runtimeSlot);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ...body, runtimeSlot }),
        redirect: "error", signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (operation === "resolve" && response.status === 404) throw new RabbitError("not_found");
        if (operation === "publish" && response.status === 400) throw new RabbitError("invalid_request");
        if (operation === "publish" && response.status === 403) throw new RabbitError("forbidden");
        if (operation === "publish" && response.status === 409) throw new RabbitError("conflict");
        throw new RabbitError("unavailable");
      }
      const parsed = schema.safeParse(await readReply(response));
      if (!parsed.success) throw new RabbitError("unavailable");
      return { data: parsed.data, created: response.status === 201 };
    } catch (error: unknown) {
      if (error instanceof RabbitError) throw error;
      console.warn("[rabbits] template Store request failed", error instanceof Error ? error.name : "UnknownError");
      throw new RabbitError("unavailable");
    }
  }

  return {
    ownerId,
    publish(input: z.infer<typeof RabbitTemplatePublishInputSchema>, version: RabbitTemplateVersion) {
      return send("publish", { ...input, version }, RabbitTemplatePublishResponseSchema);
    },
    async resolve(slug: string): Promise<RabbitTemplateVersion> {
      const { data } = await send("resolve", { slug }, RabbitTemplateResolveResponseSchema);
      return data.version;
    },
  };
}

export type RabbitTemplateStore = NonNullable<ReturnType<typeof createRabbitTemplateStore>>;
