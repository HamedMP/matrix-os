import type { Context, Hono, MiddlewareHandler } from "hono";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { CanonicalChatRequestIdSchema } from "@matrix-os/contracts";
import { BotRoutineScheduleSchema } from "@matrix-os/contracts/bots";
import { RABBIT_TEMPLATE_MAX_TRIGGERS, RabbitIdSchema } from "@matrix-os/contracts/rabbits";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { publicDraft, type HatchDraftRepository } from "./drafts.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import { exportRabbitTemplate, parseRabbitTemplateFile, rabbitTemplateDraftPayload } from "./template-transfer.js";

const ImportQuery = z.strictObject({ clientRequestId: CanonicalChatRequestIdSchema });
const ScheduleMetadata = z.object({ name: z.string(), schedule: BotRoutineScheduleSchema });

export function registerRabbitTemplateFileRoutes(routes: Hono, options: {
  db: Kysely<unknown>;
  drafts: HatchDraftRepository;
  profiles: RabbitProfileService;
  homePath: string;
  getPrincipal(context: Context): RequestPrincipal & { scopes?: readonly string[] };
  limit: MiddlewareHandler;
}): void {
  const ownerId = (context: Context) => {
    const principal = options.getPrincipal(context);
    if (principal.scopes || !isInteractiveOwnerPrincipal(context, principal)) throw new RabbitError("forbidden");
    return principal.userId;
  };

  routes.get("/api/rabbits/:rabbitId/template", async (context) => {
    const owner = ownerId(context);
    const id = RabbitIdSchema.safeParse(context.req.param("rabbitId"));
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
    context.header("Cache-Control", "private, no-store");
    return context.json(exportRabbitTemplate(profile, schedules, options.homePath));
  });

  routes.post("/api/rabbits/templates/import-file", options.limit, async (context) => {
    const recipient = ownerId(context);
    const query = ImportQuery.safeParse(context.req.query());
    if (!query.success) throw new RabbitError("invalid_request");
    const template = parseRabbitTemplateFile(await context.req.text());
    const payload = rabbitTemplateDraftPayload(template, options.homePath);
    const result = await options.drafts.create(recipient, {
      // This namespace cannot be supplied by the generic drafts route.
      clientRequestId: `file:${query.data.clientRequestId}`, source: "import", payload,
    });
    context.header("Cache-Control", "private, no-store");
    return context.json({ draft: publicDraft(result.draft) }, result.created ? 201 : 200);
  });
}
