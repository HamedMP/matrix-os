import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  SlackSpendCapUpdateSchema, SlackSpendPolicyUpdateSchema, SlackSpendQuerySchema, SlackSpendSettleSchema, SlackTeamParamSchema, type MessagingErrorCode,
} from "@matrix-os/contracts";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import { authorizeSlackDestination } from "./destination-authority.js";
import { spendMonth, spendMonths, type SlackSpendRepository } from "./spend.js";
import { ActorIdSchema } from "./types.js";
import type { SlackAppRouteOptions } from "./routes.js";

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 409 | 413 | 422 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

/**
 * Spec 2795 B6 (R-S11, Figma 42.4). Members see only their own row; org admins see everyone and set caps
 * and the org default (revision-checked). The owner computer settles a finished request's cost through
 * `POST /internal/slack/spend`, authorized by the receipt-bound destination, never by the body.
 */
export function createSlackSpendRoutes(options: SlackAppRouteOptions & { spend: SlackSpendRepository; gate: MessagingFeatureGate }) {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });
  async function access(c: Context, write: boolean) {
    const actor = ActorIdSchema.safeParse(await options.resolveActor(c));
    if (!actor.success) return { error: fail(c, "forbidden", 401) } as const;
    const team = SlackTeamParamSchema.safeParse({ teamId: c.req.param("teamId") });
    if (!team.success) return { error: fail(c, "invalid", 422) } as const;
    const installed = await options.repository.getInstallation(options.config.appId, team.data.teamId);
    if (!installed || installed.state !== "active" || !await options.isCurrentMember({ actorId: actor.data, organizationId: installed.organizationId })) {
      return { error: fail(c, "forbidden", 403) } as const;
    }
    if (!await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return { error: fail(c, "unavailable", 503) } as const;
    const admin = await options.requireOrgAdmin({ actorId: actor.data, organizationId: installed.organizationId });
    if (write && !admin) return { error: fail(c, "forbidden", 403) } as const;
    return { actorId: actor.data, orgId: installed.organizationId, admin } as const;
  }
  async function json(c: Context): Promise<unknown> {
    try { return await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return null;
    }
  }

  app.get("/api/slack/workspaces/:teamId/spend", async (c) => {
    const found = await access(c, false);
    if ("error" in found) return found.error;
    const query = SlackSpendQuerySchema.safeParse(c.req.query());
    const months = spendMonths(now());
    if (!query.success || (query.data.month && !months.includes(query.data.month))) return fail(c, "invalid", 422);
    const month = query.data.month ?? spendMonth(now());
    const page = await options.spend.list(found.orgId, month, query.data.cursor, 50, found.admin ? undefined : found.actorId);
    c.header("Cache-Control", "no-store");
    return c.json({ month, months, rows: page.rows, nextCursor: page.nextCursor, policy: await options.spend.policy(found.orgId), canEdit: found.admin, checkedAt: now().toISOString() });
  });

  app.put("/api/slack/workspaces/:teamId/spend/caps/:actorId", limit, async (c) => {
    const target = ActorIdSchema.safeParse(c.req.param("actorId"));
    const input = SlackSpendCapUpdateSchema.safeParse(await json(c));
    if (!target.success || !input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    if (await options.spend.setCap(found.orgId, target.data, input.data, found.actorId) === "conflict") return fail(c, "conflict", 409);
    return c.json({ saved: true });
  });

  app.put("/api/slack/workspaces/:teamId/spend/policy", limit, async (c) => {
    const input = SlackSpendPolicyUpdateSchema.safeParse(await json(c));
    if (!input.success) return fail(c, "invalid", 422);
    const found = await access(c, true);
    if ("error" in found) return found.error;
    if (await options.spend.updatePolicy(found.orgId, input.data, found.actorId) === "conflict") return fail(c, "conflict", 409);
    return c.json({ saved: true });
  });

  app.post("/internal/slack/spend", limit, async (c) => {
    c.header("Cache-Control", "no-store");
    const authenticate = options.authenticateScopedRuntime;
    if (!authenticate) return fail(c, "unavailable", 503);
    const runtime = await authenticate(c);
    if (!runtime || !ActorIdSchema.safeParse(runtime.ownerId).success) return fail(c, "forbidden", 401);
    const input = SlackSpendSettleSchema.safeParse(await json(c));
    if (!input.success) return fail(c, "invalid", 422);
    const key = { appId: options.config.appId, teamId: input.data.teamId, eventId: input.data.eventId };
    const authorized = await authorizeSlackDestination(options, key, runtime.ownerId, undefined, {
      runtimeId: runtime.runtimeId,
      verify: async () => {
        const current = await authenticate(c);
        return current?.runtimeId === runtime.runtimeId && current.ownerId === runtime.ownerId;
      },
    });
    if (!authorized) return fail(c, "forbidden", 403);
    return c.json(await options.spend.settle(key, input.data.microusd));
  });
  return app;
}
