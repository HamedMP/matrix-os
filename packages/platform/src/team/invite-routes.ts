/**
 * Groups and invites routes (spec 2789 §8, layer A2).
 * Reads: groups for current members, invites for admins. Writes: admins only.
 * Every mutating route (DELETE included) has `bodyLimit`. Path params are
 * parsed with Zod at the boundary; services raise typed errors only.
 */
import {
  CreateEmailInvitesInputSchema,
  CreateEmailInvitesResultSchema,
  CreateGroupInputSchema,
  CreateInviteLinkInputSchema,
  CreateInviteLinkResultSchema,
  OrganizationGroupListSchema,
  OrganizationGroupSchema,
  OrganizationInviteListSchema,
  OrganizationInviteSchema,
  RenameGroupInputSchema,
  RevokeInviteResultSchema,
  TeamActorIdSchema,
  TeamGroupIdSchema,
  TeamInviteIdSchema,
  UndoRevokeInviteInputSchema,
} from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import type { ActorResolver } from "../organizations/actor.js";
import type { TeamOrgGate } from "./feature-gate.js";
import type { TeamGroups } from "./groups.js";
import { mapTeamError, noStore, parseOrganizationId, parseTeamJson, requireTeamActor, teamJson } from "./http.js";
import type { TeamInvites } from "./invites.js";
import type { MembershipReviews } from "./membership-reviews.js";
import { requireOrgAdmin, requireOrgMember, type OrgAccessDeps } from "./org-access.js";

const JSON_LIMIT_BYTES = 16 * 1024;
const ReviewIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine((id) => id.length < 19 || id <= "9223372036854775807");
const ReviewPageSchema = z.object({
  cursor: ReviewIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const ReviewDecisionSchema = z.strictObject({
  action: z.enum(["keep", "remove"]),
  revision: z.number().int().min(1).max(2_147_483_647),
});

export function createTeamInviteRoutes(options: OrgAccessDeps & {
  gate: TeamOrgGate;
  resolveActor: ActorResolver;
  groups: TeamGroups;
  invites: TeamInvites;
  membershipReviews: MembershipReviews;
  available?: boolean;
}): Hono {
  const app = new Hono();
  const jsonLimit = bodyLimit({ maxSize: JSON_LIMIT_BYTES, onError: (c) => teamJson(c, "Request too large", 413) });
  const emptyLimit = bodyLimit({ maxSize: 1, onError: (c) => teamJson(c, "Request too large", 413) });

  /** Actor, gate, availability and org id; returns the pieces or the response to send. */
  const preamble = async (c: Context, flag?: "team_invite_links") => {
    const actorId = await requireTeamActor(c, { ...options, ...(flag ? { flag } : {}) });
    if (actorId instanceof Response) return actorId;
    if (options.available === false) return teamJson(c, "Organizations unavailable", 503);
    const organizationId = parseOrganizationId(c);
    if (!organizationId) return teamJson(c, "Invalid request", 422);
    return { actorId, organizationId };
  };

  app.get("/api/organizations/:orgId/membership-reviews", async (c) => {
    const context = await preamble(c, "team_invite_links");
    if (context instanceof Response) return context;
    const page = ReviewPageSchema.safeParse(c.req.query());
    if (!page.success) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      noStore(c);
      return c.json(await options.membershipReviews.list(context, page.data.limit, page.data.cursor));
    } catch (error: unknown) {
      return mapTeamError(c, "membership review listing", error);
    }
  });

  app.post("/api/organizations/:orgId/membership-reviews/:id/resolve", jsonLimit, async (c) => {
    const context = await preamble(c, "team_invite_links");
    if (context instanceof Response) return context;
    const id = ReviewIdSchema.safeParse(c.req.param("id"));
    const decision = await parseTeamJson(c, ReviewDecisionSchema);
    if (!id.success || !decision) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      await options.membershipReviews.resolve({ ...context, ...decision, id: id.data });
      return ok(c);
    } catch (error: unknown) {
      return mapTeamError(c, "membership review resolution", error);
    }
  });

  app.get("/api/organizations/:orgId/groups", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      await requireOrgMember(options, context);
      noStore(c);
      return c.json(OrganizationGroupListSchema.parse({ groups: await options.groups.list(context.organizationId) }));
    } catch (error: unknown) {
      return mapTeamError(c, "group listing", error);
    }
  });

  app.post("/api/organizations/:orgId/groups", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, CreateGroupInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      const result = await options.groups.create({ ...context, name: input.name });
      noStore(c);
      return c.json(OrganizationGroupSchema.parse(result.group), result.created ? 201 : 200);
    } catch (error: unknown) {
      return mapTeamError(c, "group creation", error);
    }
  });

  app.patch("/api/organizations/:orgId/groups/:groupId", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const groupId = TeamGroupIdSchema.safeParse(c.req.param("groupId"));
    const input = await parseTeamJson(c, RenameGroupInputSchema);
    if (!groupId.success || !input) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      await options.groups.rename({ organizationId: context.organizationId, groupId: groupId.data, ...input, actorId: context.actorId });
      return ok(c);
    } catch (error: unknown) {
      return mapTeamError(c, "group rename", error);
    }
  });

  app.delete("/api/organizations/:orgId/groups/:groupId", emptyLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const groupId = TeamGroupIdSchema.safeParse(c.req.param("groupId"));
    if (!groupId.success) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      await options.groups.remove({ organizationId: context.organizationId, groupId: groupId.data, actorId: context.actorId });
      return ok(c);
    } catch (error: unknown) {
      return mapTeamError(c, "group deletion", error);
    }
  });

  app.put("/api/organizations/:orgId/groups/:groupId/members/:actorId", emptyLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const groupId = TeamGroupIdSchema.safeParse(c.req.param("groupId"));
    const memberActorId = TeamActorIdSchema.safeParse(c.req.param("actorId"));
    if (!groupId.success || !memberActorId.success) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      await options.groups.addMember({ organizationId: context.organizationId, groupId: groupId.data, memberActorId: memberActorId.data, actorId: context.actorId });
      return ok(c);
    } catch (error: unknown) {
      return mapTeamError(c, "group member add", error);
    }
  });

  app.delete("/api/organizations/:orgId/groups/:groupId/members/:actorId", emptyLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const groupId = TeamGroupIdSchema.safeParse(c.req.param("groupId"));
    const memberActorId = TeamActorIdSchema.safeParse(c.req.param("actorId"));
    if (!groupId.success || !memberActorId.success) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      await options.groups.removeMember({ organizationId: context.organizationId, groupId: groupId.data, memberActorId: memberActorId.data, actorId: context.actorId });
      return ok(c);
    } catch (error: unknown) {
      return mapTeamError(c, "group member removal", error);
    }
  });

  app.get("/api/organizations/:orgId/invites", async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    try {
      const access = await requireOrgMember(options, context);
      if (access.role !== "org:admin") return teamJson(c, "Forbidden", 403);
      noStore(c);
      return c.json(OrganizationInviteListSchema.parse({ invites: await options.invites.list(context.organizationId, access.organizationSlug) }));
    } catch (error: unknown) {
      return mapTeamError(c, "invite listing", error);
    }
  });

  app.post("/api/organizations/:orgId/invites", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, CreateEmailInvitesInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    if (input.kind === "fde" && !(await options.gate.isEnabled("fde_fleets", context.actorId))) return teamJson(c, "unavailable", 503);
    try {
      const access = await requireOrgAdmin(options, context);
      const invites = await options.invites.createEmailInvites({ ...input, ...context, organizationSlug: access.organizationSlug });
      noStore(c);
      return c.json(CreateEmailInvitesResultSchema.parse({ invites }), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "invite creation", error);
    }
  });

  app.post("/api/organizations/:orgId/invite-links", jsonLimit, async (c) => {
    const context = await preamble(c, "team_invite_links");
    if (context instanceof Response) return context;
    const input = await parseTeamJson(c, CreateInviteLinkInputSchema);
    if (!input) return teamJson(c, "Invalid request", 422);
    try {
      const access = await requireOrgAdmin(options, context);
      const result = await options.invites.createLink({ ...input, ...context, organizationSlug: access.organizationSlug });
      noStore(c);
      c.header("Referrer-Policy", "no-referrer");
      return c.json(CreateInviteLinkResultSchema.parse(result), 201);
    } catch (error: unknown) {
      return mapTeamError(c, "invite link creation", error);
    }
  });

  app.delete("/api/organizations/:orgId/invites/:inviteId", emptyLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const inviteId = TeamInviteIdSchema.safeParse(c.req.param("inviteId"));
    if (!inviteId.success) return teamJson(c, "Invalid request", 422);
    try {
      await requireOrgAdmin(options, context);
      const result = await options.invites.revoke({ organizationId: context.organizationId, inviteId: inviteId.data, actorId: context.actorId });
      noStore(c);
      return c.json(RevokeInviteResultSchema.parse({ ok: true, revision: result.revision }));
    } catch (error: unknown) {
      return mapTeamError(c, "invite revocation", error);
    }
  });

  app.post("/api/organizations/:orgId/invites/:inviteId/undo-revoke", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const inviteId = TeamInviteIdSchema.safeParse(c.req.param("inviteId"));
    const input = await parseTeamJson(c, UndoRevokeInviteInputSchema);
    if (!inviteId.success || !input) return teamJson(c, "Invalid request", 422);
    try {
      const access = await requireOrgAdmin(options, context);
      const invite = await options.invites.undoRevoke({ organizationId: context.organizationId, organizationSlug: access.organizationSlug, inviteId: inviteId.data, revision: input.revision, actorId: context.actorId });
      noStore(c);
      return c.json(OrganizationInviteSchema.parse(invite));
    } catch (error: unknown) {
      return mapTeamError(c, "invite undo", error);
    }
  });

  app.post("/api/organizations/:orgId/invites/:inviteId/resend", jsonLimit, async (c) => {
    const context = await preamble(c);
    if (context instanceof Response) return context;
    const inviteId = TeamInviteIdSchema.safeParse(c.req.param("inviteId"));
    if (!inviteId.success) return teamJson(c, "Invalid request", 422);
    try {
      const access = await requireOrgAdmin(options, context);
      const invite = await options.invites.resend({ ...context, organizationSlug: access.organizationSlug, inviteId: inviteId.data });
      noStore(c);
      return c.json(OrganizationInviteSchema.parse(invite));
    } catch (error: unknown) {
      return mapTeamError(c, "invite resend", error);
    }
  });

  return app;
}

function ok(c: Context) {
  noStore(c);
  return c.json({ ok: true });
}
