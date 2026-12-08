import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  HatchCommitRequestSchema, HatchDraftCreateRequestSchema, HatchDraftDiscardRequestSchema, HatchDraftIdSchema, HatchDraftListQuerySchema, HatchDraftPatchRequestSchema,
} from "@matrix-os/contracts/rabbits";
import type { z } from "zod/v4";
import { RabbitError } from "./errors.js";
import { publicDraft, type HatchDraftRepository } from "./drafts.js";
import type { RabbitHatchService } from "./hatch-service.js";
import { templatePayload, templateSummaries } from "./template-catalog.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";

type Principal = RequestPrincipal & { scopes?: readonly string[] };

/** Hatch drafts and the hatch commit (FR-6, FR-11). Mount before `/api/rabbits/:rabbitId`. */
export function registerRabbitHatchRoutes(routes: Hono, options: {
  drafts: HatchDraftRepository;
  hatch: RabbitHatchService;
  getPrincipal(context: Context): Principal;
  limit: MiddlewareHandler;
}): void {
  const principal = (context: Context, scope: "rabbits.read" | "rabbits.write") => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes(scope)) throw new RabbitError("forbidden");
    return value;
  };
  const draftId = (context: Context) => {
    const parsed = HatchDraftIdSchema.safeParse(context.req.param("draftId"));
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  const body = async <S extends z.ZodType>(context: Context, schema: S): Promise<z.infer<S>> => {
    const parsed = schema.safeParse(await context.req.json());
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  const json = (context: Context, payload: unknown, status: 200 | 201 = 200) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(payload, status);
  };

  routes.post("/api/rabbits/drafts", options.limit, async (context) => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, HatchDraftCreateRequestSchema);
    const fromTemplate = request.templateId ? templatePayload(request.templateId) : null;
    if (request.templateId && !fromTemplate) throw new RabbitError("not_found");
    const result = await options.drafts.create(userId, { clientRequestId: request.clientRequestId, source: request.source, payload: fromTemplate ?? request.payload ?? {},
      templateId: request.templateId ?? null });
    return json(context, { draft: publicDraft(result.draft) }, result.created ? 201 : 200);
  });
  routes.get("/api/rabbits/templates", (context) => {
    principal(context, "rabbits.read");
    return json(context, { templates: templateSummaries() });
  });
  routes.get("/api/rabbits/drafts", async (context) => {
    const { userId } = principal(context, "rabbits.read");
    // `?templateId=` narrows to the unfinished drafts of one template, so a client resumes that draft instead of starting another.
    const query = HatchDraftListQuerySchema.safeParse(context.req.query());
    if (!query.success) throw new RabbitError("invalid_request");
    const filter = query.data.templateId === undefined ? {} : { templateId: query.data.templateId };
    return json(context, { drafts: (await options.drafts.listLive(userId, filter)).map(publicDraft) });
  });
  routes.get("/api/rabbits/drafts/:draftId", async (context) => {
    const draft = await options.drafts.get(principal(context, "rabbits.read").userId, draftId(context));
    if (!draft) throw new RabbitError("not_found");
    return json(context, { draft: publicDraft(draft) });
  });
  routes.patch("/api/rabbits/drafts/:draftId", options.limit, async (context) => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, HatchDraftPatchRequestSchema);
    return json(context, { draft: publicDraft(await options.drafts.patch(userId, draftId(context), request)) });
  });
  routes.delete("/api/rabbits/drafts/:draftId", options.limit, async (context) => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, HatchDraftDiscardRequestSchema);
    await options.drafts.discard(userId, draftId(context), request.baseRevision);
    return json(context, { discarded: true });
  });
  routes.post("/api/rabbits/drafts/:draftId/hatch", options.limit, async (context) => {
    const value = principal(context, "rabbits.write");
    const request = await body(context, HatchCommitRequestSchema);
    // Like /autonomy, only an owner session may choose the new rabbit's autonomy and daily budget.
    const ownerSession = !value.scopes && isInteractiveOwnerPrincipal(context, value);
    const result = await options.hatch.hatch(value.userId, draftId(context), request, { ownerSession });
    return json(context, result, result.operation === "created" ? 201 : 200);
  });
}
