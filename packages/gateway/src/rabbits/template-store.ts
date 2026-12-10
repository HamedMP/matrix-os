import { z } from "zod/v4";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  RABBIT_TEMPLATE_MAX_BYTES, RabbitTemplatePublishResponseSchema, RabbitTemplateResolveResponseSchema,
  RABBIT_TEMPLATE_SESSION_HEADER, RABBIT_TEMPLATE_SESSION_TTL_MS, RabbitTemplateSessionTupleSchema, RabbitTemplateSessionVerifyResponseSchema,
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
  const machine = z.uuid().safeParse(env.MATRIX_MACHINE_ID);
  const token = env.MATRIX_SYNC_RUNTIME_TOKEN;
  const base = URL.parse(env.PLATFORM_INTERNAL_URL ?? "");
  if (!ownerId || !SAFE_PRINCIPAL_USER_ID.test(ownerId) || !handle.success || !slot.success || !machine.success || !token || !base
      || (base.protocol !== "https:" && base.protocol !== "http:") || base.username || base.password) return null;
  const runtimeSlot = slot.data;
  const machineId = machine.data;
  const machineUrl = new URL(`/internal/containers/${handle.data}/`, base);

  async function send<S extends z.ZodType>(operation: "publish" | "resolve" | "verify", body: object, schema: S,
    admission?: { proof: string; signal: AbortSignal }) {
    const url = new URL(operation === "verify" ? "rabbit-template-sessions/verify" : `store/rabbit-templates/${operation}`, machineUrl);
    url.searchParams.set("runtimeSlot", runtimeSlot);
    try {
      const timeout = AbortSignal.timeout(5_000);
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json",
          ...(admission ? { [RABBIT_TEMPLATE_SESSION_HEADER]: admission.proof } : {}) },
        body: JSON.stringify({ ...body, runtimeSlot }),
        redirect: "error", signal: admission ? AbortSignal.any([timeout, admission.signal]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (operation === "verify" && (response.status === 401 || response.status === 403)) throw new RabbitError("forbidden");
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
    async verifySession(request: { method: string; path: string; query: string; bodySha256: string }, proof: string, signal: AbortSignal) {
      const tuple = RabbitTemplateSessionTupleSchema.safeParse({ ...request, ownerId, machineId, runtimeSlot });
      if (!tuple.success) throw new RabbitError("forbidden");
      const { data: { verified } } = await send("verify", tuple.data, RabbitTemplateSessionVerifyResponseSchema, { proof, signal });
      const now = Date.now();
      if (verified.expiresAt <= now || verified.expiresAt > now + RABBIT_TEMPLATE_SESSION_TTL_MS
          || Object.keys(tuple.data).some((key) => {
            const field = key as keyof typeof tuple.data;
            return tuple.data[field] !== verified[field];
          })) throw new RabbitError("forbidden");
    },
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
