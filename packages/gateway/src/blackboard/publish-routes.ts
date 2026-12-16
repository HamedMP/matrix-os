/**
 * Publishing routes (spec 2797 → Gateway API → REST; Security → Auth matrix).
 * Owner only, behind the `blackboard-shell` gate, Zod at the boundary, a body
 * limit on every mutating method including DELETE, and fixed client errors.
 * A publish without the host prompt's one-time token only opens the prompt
 * (202); a publish with a spent, foreign or stale token is 403.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  ListingIdSchema,
  OwnerBlockTypeSchema,
  PublicationIdSchema,
  PublishGalleryRequestSchema,
  PublishViewRequestSchema,
  ViewIdSchema,
} from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import { PublishError, type PublishResult, type PublishService, type PublishTarget } from "./publish.js";
import { PublishLimitError } from "./publish-store.js";

const LIMITS = { publish: 4 * 1024, small: 1024 } as const;
const EmptyBody = z.strictObject({});

const MESSAGES: Record<PublishError["code"], { status: 400 | 403 | 404 | 409 | 503; error: string }> = {
  confirm_required: { status: 403, error: "Confirm in the publish prompt first." },
  contrast: { status: 400, error: "Some text in this theme is too faint to publish. Change the theme first." },
  limit: { status: 409, error: "You have reached the publishing limit." },
  invalid: { status: 400, error: "This cannot be published or installed." },
  unavailable: { status: 503, error: "Publishing is not available here." },
  not_found: { status: 404, error: "Not found" },
};

export interface PublishRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId" | "getPrincipal"> {
  publish: PublishService | null;
}

function param<T extends z.ZodType>(c: Context, name: string, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.param(name));
  if (!parsed.success) throw new BadRequestError();
  return parsed.data;
}

function answer(c: Context, result: PublishResult) {
  return result.ok ? c.json({ id: result.id, url: result.url }, 201) : c.json({ ok: false, code: "approval_required", trustId: result.trustId }, 202);
}

export function createPublishRoutes(deps: PublishRouteDeps): Hono {
  const app = new Hono();
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });

  const handle = (run: (c: Context, ownerId: string, service: PublishService) => Promise<Response>) => async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      if (!deps.publish) throw new UnavailableError();
      return await run(c, ownerId, deps.publish);
    } catch (error) {
      if (error instanceof PublishLimitError) return c.json({ error: MESSAGES.limit.error }, 409);
      if (error instanceof PublishError) {
        const { status, error: message } = MESSAGES[error.code];
        const issues = error.issues.slice(0, 20).map(({ rule, message: text }) => ({ rule, message: text }));
        return c.json({ error: message, code: error.code, ...(issues.length > 0 ? { issues } : {}) }, status);
      }
      return fail(c, error);
    }
  };

  const principal = (c: Context): RequestPrincipal | null => deps.getPrincipal?.(c) ?? null;
  const publish = (c: Context, ownerId: string, service: PublishService, target: PublishTarget, input: z.infer<typeof PublishViewRequestSchema>) =>
    service.publish(ownerId, input.visibility === "link" ? principal(c) : null, target, input).then((result) => answer(c, result));

  app.post("/views/:id/publish", limit(LIMITS.publish), handle(async (c, ownerId, service) => {
    const viewId = param(c, "id", ViewIdSchema);
    return publish(c, ownerId, service, { kind: "view", viewId }, await body(c, PublishViewRequestSchema));
  }));
  app.post("/space/publish", limit(LIMITS.publish), handle(async (c, ownerId, service) =>
    publish(c, ownerId, service, { kind: "space" }, await body(c, PublishGalleryRequestSchema))));
  app.post("/blocks/:type/publish", limit(LIMITS.publish), handle(async (c, ownerId, service) => {
    const type = param(c, "type", OwnerBlockTypeSchema);
    return publish(c, ownerId, service, { kind: "block", type }, await body(c, PublishGalleryRequestSchema));
  }));

  app.get("/publications", handle(async (c, ownerId, service) => c.json({ publications: await service.list(ownerId) })));
  app.delete("/publications/:id", limit(LIMITS.small), handle(async (c, ownerId, service) => {
    const id = param(c, "id", PublicationIdSchema);
    await body(c, EmptyBody);
    await service.takeDown(ownerId, id);
    return c.json({ ok: true });
  }));

  app.get("/gallery/:id", handle(async (c, _ownerId, service) => c.json(await service.preview(param(c, "id", ListingIdSchema)))));
  app.post("/gallery/:id/import", limit(LIMITS.small), handle(async (c, ownerId, service) => {
    const id = param(c, "id", ListingIdSchema);
    await body(c, EmptyBody);
    const { trustId } = await service.requestImport(ownerId, id);
    return c.json({ ok: false, code: "approval_required", trustId }, 202);
  }));

  return app;
}
