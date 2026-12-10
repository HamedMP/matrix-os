import { createHash } from "node:crypto";
import type { Context } from "hono";
import { sql, type Kysely } from "kysely";
import { BotRoutineScheduleSchema } from "@matrix-os/contracts/bots";
import {
  RABBIT_TEMPLATE_MAX_TRIGGERS, RABBIT_TEMPLATE_SESSION_HEADER, RABBIT_TEMPLATE_SESSION_MAX_PROOF, RabbitIdSchema,
} from "@matrix-os/contracts/rabbits";
import { z } from "zod/v4";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import type { RabbitTemplateStore } from "./template-store.js";
import { exportRabbitTemplate } from "./template-transfer.js";

const ScheduleMetadata = z.object({ name: z.string(), schedule: BotRoutineScheduleSchema });

export async function requireTemplateOwner(context: Context, principal: RequestPrincipal & { scopes?: readonly string[] }, store: RabbitTemplateStore | null) {
  if (principal.scopes || principal.source !== "platform-verified" || !isInteractiveOwnerPrincipal(context, principal)) throw new RabbitError("forbidden");
  const proof = context.req.header(RABBIT_TEMPLATE_SESSION_HEADER);
  if (!proof || proof.length > RABBIT_TEMPLATE_SESSION_MAX_PROOF) throw new RabbitError("forbidden");
  if (!store) throw new RabbitError("unavailable");
  if (principal.userId !== store.ownerId) throw new RabbitError("forbidden");

  const { pathname, search } = new URL(context.req.url);
  const bodySha256 = createHash("sha256").update(Buffer.from(await context.req.arrayBuffer())).digest("hex");
  await store.verifySession({ method: context.req.method, path: pathname, query: search, bodySha256 }, proof, context.req.raw.signal);
  return { owner: principal.userId, store };
}

export async function readRabbitTemplateVersion(options: {
  db: Kysely<unknown>;
  profiles: RabbitProfileService;
  homePath: string;
}, owner: string, rawRabbitId: unknown) {
  const id = RabbitIdSchema.safeParse(rawRabbitId);
  if (!id.success) throw new RabbitError("invalid_request");
  const profile = await options.profiles.profile(owner, id.data);
  if (profile.isMatrixRabbit || profile.scope !== "personal") throw new RabbitError("forbidden");

  const { rows } = await sql<{ proposal: unknown }>`SELECT proposal FROM bot_routines
    WHERE owner_id = ${owner} AND bot_id = ${id.data} AND status <> 'archived'
    ORDER BY routine_id LIMIT ${RABBIT_TEMPLATE_MAX_TRIGGERS + 1}`.execute(options.db);
  if (rows.length > RABBIT_TEMPLATE_MAX_TRIGGERS) throw new RabbitError("capacity");
  const schedules = rows.map(({ proposal }) => {
    const metadata = ScheduleMetadata.safeParse(proposal);
    if (!metadata.success) throw new RabbitError("unavailable");
    return { kind: "schedule" as const, ...metadata.data };
  });
  return exportRabbitTemplate(profile, schedules, options.homePath);
}
