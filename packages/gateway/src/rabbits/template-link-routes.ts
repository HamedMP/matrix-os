import { createHash } from "node:crypto";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Kysely } from "kysely";
import {
  RABBIT_TEMPLATE_LINK_PREFIX, RabbitTemplateImportLinkInputSchema, RabbitTemplatePublishInputSchema,
  type RabbitTemplateVersion,
} from "@matrix-os/contracts/rabbits";
import type { RequestPrincipal } from "../request-principal.js";
import { publicDraft, type HatchDraftRepository } from "./drafts.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import { interactiveTemplateOwner, readRabbitTemplateVersion } from "./template-source.js";
import type { RabbitTemplateStore } from "./template-store.js";
import { rabbitTemplateDraftPayload, verifyRabbitTemplateVersion } from "./template-transfer.js";

function verifiedStoreVersion(version: RabbitTemplateVersion) {
  try {
    return verifyRabbitTemplateVersion(version);
  } catch (error: unknown) {
    if (error instanceof RabbitError) throw new RabbitError("unavailable");
    throw error;
  }
}

export function registerRabbitTemplateLinkRoutes(routes: Hono, options: {
  db: Kysely<unknown>;
  drafts: HatchDraftRepository;
  profiles: RabbitProfileService;
  homePath: string;
  store: RabbitTemplateStore | null;
  getPrincipal(context: Context): RequestPrincipal & { scopes?: readonly string[] };
  limit: MiddlewareHandler;
}): void {
  const requireStore = (context: Context) => {
    const owner = interactiveTemplateOwner(context, options.getPrincipal(context));
    if (!options.store) throw new RabbitError("unavailable");
    if (owner !== options.store.ownerId) throw new RabbitError("forbidden");
    return { owner, store: options.store };
  };

  routes.post("/api/rabbits/:rabbitId/template/publish", options.limit, async (context) => {
    const { owner, store } = requireStore(context);
    const input = RabbitTemplatePublishInputSchema.safeParse(await context.req.json());
    if (!input.success) throw new RabbitError("invalid_request");
    const version = await readRabbitTemplateVersion(options, owner, context.req.param("rabbitId"));
    const result = await store.publish(input.data, version);
    verifiedStoreVersion(result.data.link.version);
    if (result.data.link.version.sha256 !== version.sha256) throw new RabbitError("conflict");
    context.header("Cache-Control", "private, no-store");
    return context.json(result.data, result.created ? 201 : 200);
  });

  routes.post("/api/rabbits/templates/import-link", options.limit, async (context) => {
    const { owner, store } = requireStore(context);
    const input = RabbitTemplateImportLinkInputSchema.safeParse(await context.req.json());
    if (!input.success) throw new RabbitError("invalid_request");
    const slug = input.data.url.slice(RABBIT_TEMPLATE_LINK_PREFIX.length);
    // Resolve again even for a retry. Store derives the recipient from this machine's slot credential.
    const template = verifiedStoreVersion(await store.resolve(slug));
    const payload = rabbitTemplateDraftPayload(template, options.homePath);
    const requestId = createHash("sha256").update(`${slug}\0${input.data.clientRequestId}`).digest("hex");
    const result = await options.drafts.create(owner, { clientRequestId: `link:${requestId}`, source: "import", payload });
    context.header("Cache-Control", "private, no-store");
    return context.json({ draft: publicDraft(result.draft) }, result.created ? 201 : 200);
  });
}
