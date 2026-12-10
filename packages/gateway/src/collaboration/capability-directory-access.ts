import { sql, type Transaction } from "kysely";
import type { OwnerCollaborationDatabase } from "./database.js";
import type { CollaborationAuthority } from "./authority.js";
import { CollaborationAuthorizationError } from "./authority-error.js";
import type { CollaborationCapabilityRepository } from "./capability-repository.js";
import type { CollaborationRepository } from "./repository.js";
import { hasRetiredLegacyAuthority, type ScopeRow } from "./repository-shared.js";

type RevocationRecipient = { actorId: string } & (
  | { status: "accepted" | "revoked" }
  | { status: "invited"; invitationId?: string; grantId?: string }
);

/** Resolve the aggregate directory entry after an owner revokes one source of access. */
export function createGrantRevocationDirectoryReader(options: {
  authority: Pick<CollaborationAuthority, "authorize" | "organizationPrecondition">;
  repository: Pick<CollaborationRepository, "db" | "getScope" | "getMember">;
  grants: Pick<CollaborationCapabilityRepository, "resolveActorGrants">;
  now?: () => Date;
}): (input: { scopeId: string; authorityGeneration: number; actorId: string }) => Promise<RevocationRecipient> {
  const now = options.now ?? (() => new Date());
  return async ({ scopeId, authorityGeneration, actorId }) => {
    const revoked = { actorId, status: "revoked" } as const;
    const scope = await options.repository.getScope(scopeId);
    if (!scope?.organizationId || scope.membershipMode !== "direct" || scope.authorityGeneration !== authorityGeneration
      || (scope.lifecycle !== "shared" && scope.lifecycle !== "archived")) return revoked;
    try {
      const current = await options.authority.authorize({ scopeId, actorId, action: "read" });
      return current.authorityGeneration === authorityGeneration && current.organizationId === scope.organizationId
        ? { actorId, status: "accepted" } : revoked;
    } catch (error: unknown) {
      if (!isAccessDenied(error)) throw error;
    }
    if (scope.lifecycle !== "shared") return revoked;
    const [member, grants] = await Promise.all([
      options.repository.getMember(scopeId, actorId), options.grants.resolveActorGrants(scopeId, actorId),
    ]);
    if (!grants || Number(grants.scope.auth_epoch) !== scope.authEpoch) {
      throw new CollaborationAuthorizationError("unavailable", "Share changed during directory projection");
    }
    const currentTime = now().getTime();
    const pending = grants.memberGrant;
    const grantId = pending?.state === "pending" && pending.organization_id === scope.organizationId
      && (pending.expires_at === null || new Date(pending.expires_at).getTime() > currentTime) ? pending.id : undefined;
    const invitationId = member?.status === "pending" && member.invitationId && !member.dispositionedAt
      && (!member.expiresAt || Date.parse(member.expiresAt) > currentTime)
      && !await hasRetiredLegacyAuthority(options.repository.db, scopeId) ? member.invitationId : undefined;
    if (!invitationId && !grantId) return revoked;
    try {
      await options.authority.organizationPrecondition.require({ organizationId: scope.organizationId, actorId });
      return { actorId, status: "invited", ...(invitationId ? { invitationId } : {}), ...(grantId ? { grantId } : {}) };
    } catch (error: unknown) {
      if (!isAccessDenied(error)) throw error;
      return revoked;
    }
  };
}

function isAccessDenied(error: unknown): boolean {
  return error instanceof CollaborationAuthorizationError && (error.code === "not_found" || error.code === "forbidden");
}

/** Discovery preserves access from another grant after a declined invitation. */
export async function actorRetainsGrantAccess(
  trx: Transaction<OwnerCollaborationDatabase>, scope: ScopeRow,
  input: { actorId: string; membershipEvidenceEpoch: string }, now: string,
): Promise<boolean> {
  if (scope.owner_id === input.actorId) return true;
  const epoch = /^\d{1,20}$/.test(input.membershipEvidenceEpoch) ? input.membershipEvidenceEpoch : null;
  const grant = await trx.selectFrom("collaboration_grants as g")
    .leftJoin("collaboration_grant_activations as a", (join) => join
      .onRef("a.grant_id", "=", "g.id").on("a.actor_id", "=", input.actorId))
    .select("g.id").where("g.scope_id", "=", scope.id)
    .where("g.state", "=", "active")
    .where((eb) => eb.or([eb("g.expires_at", "is", null), eb("g.expires_at", ">", now)]))
    .where((eb) => eb.or([
      eb.and([eb("g.audience_kind", "=", "member"), eb("g.audience_actor_id", "=", input.actorId)]),
      ...(epoch === null ? [] : [eb.and([
        eb("g.audience_kind", "=", "organization"), eb("a.state", "=", "active"),
        eb("a.membership_evidence_epoch", ">=", sql<string>`${epoch}::bigint`),
      ])]),
    ])).limit(1).executeTakeFirst();
  return grant !== undefined;
}
