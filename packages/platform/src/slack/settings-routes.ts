import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { SlackRouteSettingsUpdateSchema, SlackTeamParamSchema, type MessagingErrorCode, type SlackRouteSettings, type SlackWorkspaceSummary } from "@matrix-os/contracts";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import type { SlackRouteSettingsRepository, SlackRouteState } from "./route-settings.js";
import { ActorIdSchema, type SlackAuthorityDependencies } from "./types.js";

export interface SlackSettingsRouteOptions extends Pick<SlackAuthorityDependencies, "resolveActor" | "requireOrgAdmin" | "isCurrentMember"> {
  appId: string;
  routeSettings: SlackRouteSettingsRepository;
  gate: MessagingFeatureGate;
  now?: () => Date;
}

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 404 | 409 | 413 | 422 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

/**
 * Spec 2795 B1 (Figma 42.2): Slack workspace summary and route switches.
 * Members read; current org admins write (R-U3). Writes are revision-checked (R-X2)
 * and the CSRF Origin check is the Slack app's `/api/slack/*` middleware.
 */
export function createSlackSettingsRoutes(options: SlackSettingsRouteOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });
  async function actor(c: Context): Promise<string | null> {
    const parsed = ActorIdSchema.safeParse(await options.resolveActor(c));
    return parsed.success ? parsed.data : null;
  }
  async function workspace(c: Context, actorId: string) {
    const params = SlackTeamParamSchema.safeParse(c.req.param());
    if (!params.success) return { error: fail(c, "invalid", 422) } as const;
    const installation = await options.routeSettings.activeInstallation(options.appId, params.data.teamId);
    // A workspace the caller cannot see is indistinguishable from one that is not installed.
    if (!installation || !await options.isCurrentMember({ actorId, organizationId: installation.organization_id })) return { error: fail(c, "forbidden", 403) } as const;
    // Slack messaging rolls out per organization: the same subject message routing uses. Off is 503, never 404.
    if (!await options.gate.isEnabled(SLACK_ROUTES_FLAG, installation.organization_id)) return { error: fail(c, "unavailable", 503) } as const;
    return { installation, teamId: params.data.teamId } as const;
  }
  function view(state: SlackRouteState, generation: number, canEdit: boolean): SlackRouteSettings {
    return { ...state, generation, guests: "denied", canEdit };
  }

  const guard = async (c: Context, next: () => Promise<void>) => {
    const actorId = await actor(c);
    if (!actorId) return fail(c, "forbidden", 401);
    await next();
  };
  for (const path of ["/api/slack/workspaces", "/api/slack/workspaces/:teamId/routes", "/api/slack/workspaces/:teamId/summary"]) app.use(path, guard);

  app.get("/api/slack/workspaces", async (c) => {
    const actorId = (await actor(c))!;
    const checkedAt = now().toISOString();
    const workspaces: SlackWorkspaceSummary[] = [];
    let gated = 0;
    // Page through every active workspace (bounded), so later teams never disappear behind a global page.
    // Membership and the flag are checked once per organization in this request.
    const allowed = new Map<string, "member" | "gated" | "no">();
    let after: string | undefined;
    for (let page = 0; page < 25 && workspaces.length < 20; page++) {
      const rows = await options.routeSettings.activeInstallations(options.appId, after);
      if (!rows.length) break;
      after = rows.at(-1)!.team_id;
      for (const row of rows) {
        if (workspaces.length >= 20) break;
        let access = allowed.get(row.organization_id);
        if (!access) {
          access = !await options.isCurrentMember({ actorId, organizationId: row.organization_id }) ? "no"
            : await options.gate.isEnabled(SLACK_ROUTES_FLAG, row.organization_id) ? "member" : "gated";
          allowed.set(row.organization_id, access);
        }
        if (access === "gated") gated += 1;
        if (access !== "member") continue;
        workspaces.push({ teamId: row.team_id, organizationId: row.organization_id, teamName: null, state: row.state, installedAt: new Date(row.updated_at).toISOString(),
          linkedPeople: await options.routeSettings.linkedPeople(options.appId, row.team_id), checkedAt });
      }
      if (rows.length < 200) break;
    }
    // Every workspace the caller belongs to is off: the feature is unavailable, not empty.
    if (!workspaces.length && gated) return fail(c, "unavailable", 503);
    c.header("Cache-Control", "no-store");
    return c.json({ workspaces });
  });

  app.get("/api/slack/workspaces/:teamId/summary", async (c) => {
    const actorId = (await actor(c))!;
    const found = await workspace(c, actorId);
    if ("error" in found) return found.error;
    const summary: SlackWorkspaceSummary = { teamId: found.teamId, organizationId: found.installation.organization_id, teamName: null, state: found.installation.state,
      installedAt: new Date(found.installation.updated_at).toISOString(), linkedPeople: await options.routeSettings.linkedPeople(options.appId, found.teamId),
      checkedAt: now().toISOString() };
    c.header("Cache-Control", "no-store");
    return c.json(summary);
  });

  app.get("/api/slack/workspaces/:teamId/routes", async (c) => {
    const actorId = (await actor(c))!;
    const found = await workspace(c, actorId);
    if ("error" in found) return found.error;
    const canEdit = await options.requireOrgAdmin({ actorId, organizationId: found.installation.organization_id });
    const generation = found.installation.generation;
    const state = await options.routeSettings.getForInstallation(options.appId, found.teamId, generation);
    if (!state) return fail(c, "forbidden", 403);
    c.header("Cache-Control", "no-store");
    return c.json(view(state, generation, canEdit));
  });

  app.put("/api/slack/workspaces/:teamId/routes", limit, async (c) => {
    const actorId = (await actor(c))!;
    const found = await workspace(c, actorId);
    if ("error" in found) return found.error;
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return fail(c, "invalid", 422);
    }
    const input = SlackRouteSettingsUpdateSchema.safeParse(body);
    if (!input.success) return fail(c, "invalid", 422);
    if (!await options.requireOrgAdmin({ actorId, organizationId: found.installation.organization_id })) return fail(c, "forbidden", 403);
    const generation = found.installation.generation;
    c.header("Cache-Control", "no-store");
    if (input.data.generation !== generation) {
      const current = await options.routeSettings.getForInstallation(options.appId, found.teamId, generation);
      if (!current) return fail(c, "forbidden", 403);
      return c.json({ error: "conflict", current: view(current, generation, true) }, 409);
    }
    const result = await options.routeSettings.update(options.appId, found.teamId, input.data, actorId, generation);
    if (result.status === "forbidden") return fail(c, "forbidden", 403);
    if (result.status === "conflict") return c.json({ error: "conflict", current: view(result.settings, generation, true) }, 409);
    return c.json(view(result.settings, generation, true));
  });
  return app;
}
