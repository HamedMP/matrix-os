import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { RabbitIdSchema } from "#rabbits/ids";

export const RABBIT_TEMPLATE_SESSION_HEADER = "x-matrix-rabbit-template-session";
export const RABBIT_TEMPLATE_SESSION_TTL_MS = 60_000;
export const RABBIT_TEMPLATE_SESSION_MAX_PROOF = 4096;

export function isRabbitTemplateSessionPath(method: string, path: string): boolean {
  if (method === "POST" && (path === "/api/rabbits/templates/import-file" || path === "/api/rabbits/templates/import-link")) return true;
  const source = /^\/api\/rabbits\/([^/]+)\/template(\/publish)?$/.exec(path);
  return Boolean(source && RabbitIdSchema.safeParse(source[1]).success && method === (source[2] ? "POST" : "GET"));
}

/** Existing first-party routes that can use the Web gallery's exact computer binding. */
export function isRabbitTemplateBrowserBindingPath(method: string, path: string): boolean {
  return (method === "GET" && path === "/api/system/info")
    || (method === "POST" && /^\/api\/v1\/rabbits(?:\.[a-z][A-Za-z0-9]*)+$/.test(path))
    || isRabbitTemplateSessionPath(method, path);
}

export const RabbitTemplateSessionTupleSchema = z.strictObject({
  ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  machineId: z.uuid(),
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  method: z.enum(["GET", "POST"]),
  path: z.string().max(128),
  query: z.string().max(256).refine((value) => value === "" || value.startsWith("?")),
  bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
}).refine(({ method, path }) => isRabbitTemplateSessionPath(method, path), { message: "Invalid template transfer path" });
export type RabbitTemplateSessionTuple = z.infer<typeof RabbitTemplateSessionTupleSchema>;

export const RabbitTemplateSessionVerifyResponseSchema = z.strictObject({
  verified: RabbitTemplateSessionTupleSchema.safeExtend({ expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
});
