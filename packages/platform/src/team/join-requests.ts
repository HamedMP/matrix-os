/**
 * The admin queue of people waiting on an approval link (spec 2789 R-12, R-13; review #4128 P0-3).
 *
 * It reads redemptions, not invites, so a person stays listed after their link is used up,
 * expired or pushed out of the capped invite history. Keyset paging on (requested time, invite,
 * person). Each row carries the redemption revision that a decision must send back.
 */
import { JoinRequestSchema, TeamActorIdSchema, TeamInviteIdSchema, type JoinRequestPage } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";
import { TeamOrgError } from "./http.js";
import { inviteLinkLabel } from "./invite-codes.js";
import type { TeamMemberProfile } from "./roster-read.js";

/**
 * How long a link join waits for an admin (spec 2789 §11: link approvals, 7 days). Counted from the
 * moment the request started waiting (`updated_at`; nothing else touches a waiting row). After it,
 * the request leaves this queue, no decision applies, and the sweeper ends it and returns its seat.
 */
export const APPROVAL_REQUEST_TTL_MS = 7 * 24 * 60 * 60_000;

interface Position { requestedAt: Date; inviteId: string; actorId: string }

function encodeCursor(position: Position): string {
  return Buffer.from(`${position.requestedAt.getTime()}:${position.inviteId}:${position.actorId}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): Position {
  const [time = "", inviteId = "", actorId = ""] = Buffer.from(cursor, "base64url").toString("utf8").split(":");
  const requestedAt = new Date(Number(time));
  if (!/^\d{1,16}$/.test(time) || Number.isNaN(requestedAt.getTime()) || !TeamInviteIdSchema.safeParse(inviteId).success || !TeamActorIdSchema.safeParse(actorId).success) {
    throw new TeamOrgError("invalid", "Invalid request");
  }
  return { requestedAt, inviteId, actorId };
}

export async function listJoinRequests(
  deps: { db: Kysely<TeamOrgDatabase>; resolveProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>> },
  input: { organizationId: string; organizationSlug: string; limit: number; cursor?: string; now: Date },
): Promise<JoinRequestPage> {
  const after = input.cursor ? decodeCursor(input.cursor) : undefined;
  let query = deps.db.selectFrom("organization_invite_redemptions as r")
    .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
    .select(["r.invite_id", "r.actor_id", "r.created_at", "r.revision", "i.role", "i.code_preview"])
    .where("i.organization_id", "=", input.organizationId).where("r.state", "=", "awaiting_approval")
    .where("r.updated_at", ">", new Date(input.now.getTime() - APPROVAL_REQUEST_TTL_MS))
    .orderBy("r.created_at").orderBy("r.invite_id").orderBy("r.actor_id")
    .limit(input.limit + 1);
  if (after) query = query.where(sql<boolean>`(r.created_at, r.invite_id, r.actor_id) > (${after.requestedAt}, ${after.inviteId}::uuid, ${after.actorId})`);
  const rows = await query.execute();
  const page = rows.slice(0, input.limit);
  // Names are display only; the queue still works when the lookup fails.
  const profiles = await deps.resolveProfiles?.(page.map((row) => row.actor_id)).catch((error: unknown) => {
    console.warn("[team] applicant profile lookup failed", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  });
  const last = page.at(-1);
  return {
    requests: page.map((row) => {
      const profile = profiles?.get(row.actor_id);
      const email = JoinRequestSchema.shape.emailAddress.safeParse(profile?.emailAddress ?? undefined);
      return {
        inviteId: row.invite_id,
        actorId: row.actor_id,
        ...(profile?.displayName?.trim() ? { displayName: profile.displayName.trim().slice(0, 200) } : {}),
        ...(email.success && email.data ? { emailAddress: email.data } : {}),
        label: inviteLinkLabel(input.organizationSlug, row.code_preview),
        role: row.role,
        requestedAt: row.created_at.toISOString(),
        revision: Number(row.revision),
      };
    }),
    ...(rows.length > input.limit && last ? { nextCursor: encodeCursor({ requestedAt: last.created_at, inviteId: last.invite_id, actorId: last.actor_id }) } : {}),
  };
}
