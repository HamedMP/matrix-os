import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { CanonicalChatRequestIdSchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { publicDraft, type HatchDraftRepository } from "./drafts.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import { parseRabbitTemplateFile, rabbitTemplateDraftPayload } from "./template-transfer.js";
import { readRabbitTemplateVersion, requireTemplateOwner } from "./template-source.js";
import type { RabbitTemplateStore } from "./template-store.js";

const ImportQuery = z.strictObject({ clientRequestId: CanonicalChatRequestIdSchema });

export function registerRabbitTemplateFileRoutes(routes: Hono, options: {
  db: Kysely<unknown>;
  drafts: HatchDraftRepository;
  profiles: RabbitProfileService;
  homePath: string;
  store: RabbitTemplateStore | null;
  getPrincipal(context: Context): RequestPrincipal & { scopes?: readonly string[] };
  limit: MiddlewareHandler;
}): void {
  const ownerId = async (context: Context) => (await requireTemplateOwner(context, options.getPrincipal(context), options.store)).owner;

  routes.get("/api/rabbits/:rabbitId/template", async (context) => {
    const owner = await ownerId(context);
    const version = await readRabbitTemplateVersion(options, owner, context.req.param("rabbitId"));
    context.header("Cache-Control", "private, no-store");
    return context.json(version);
  });

  routes.post("/api/rabbits/templates/import-file", options.limit, async (context) => {
    const recipient = await ownerId(context);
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
