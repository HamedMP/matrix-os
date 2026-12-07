import type { Selectable, Transaction } from "kysely";
import { hasPrivateSlackChatMaterial } from "../chat/drive-sharing-guard.js";
import type { OwnerCollaborationDatabase, CollaborationScopesTable } from "./database.js";
import { CollaborationAuthorizationError, type AuthorizedCollaborationContext } from "./authority.js";
import { isActivationCurrent } from "./capability-evaluator.js";
import { hasRetiredLegacyAuthority } from "./repository-shared.js";

/** Fresh Clerk and grant evidence is supplied by CollaborationAuthority before the transaction. */
export type SharedChatAuthorizer = (
  scopeId: string,
  actorId: string,
  action: "request_ai" | "control_execution",
) => Promise<AuthorizedCollaborationContext>;

export type SharedChatAction = "read" | "discuss" | Parameters<SharedChatAuthorizer>[2];

/** Lock an inherited Project before its Chat, matching assignment and Company Brain.
 * The authority preflight supplies the expected parent; the fence rejects reparenting
 * before it can acquire a different Project after the Chat has been locked. */
export async function lockSharedChatMembershipScope(
  trx: Transaction<OwnerCollaborationDatabase>,
  context: Pick<AuthorizedCollaborationContext, "scopeId" | "membershipScopeId"> | undefined,
): Promise<void> {
  if (!context || context.membershipScopeId === context.scopeId) return;
  await trx.selectFrom("collaboration_scopes").select("id")
    .where("id", "=", context.membershipScopeId).forUpdate().executeTakeFirst();
}

/** Locks the same scopes grant mutations advance, so a preflight cannot survive revocation. */
export function fenceSharedChatAuthority(
  trx: Transaction<OwnerCollaborationDatabase>,
  scope: Selectable<CollaborationScopesTable>,
  context: AuthorizedCollaborationContext,
  actorId: string,
  action: "read",
  clock?: () => Date,
): Promise<"owner" | "editor" | "viewer">;
export function fenceSharedChatAuthority(
  trx: Transaction<OwnerCollaborationDatabase>,
  scope: Selectable<CollaborationScopesTable>,
  context: AuthorizedCollaborationContext,
  actorId: string,
  action: Exclude<SharedChatAction, "read">,
  clock?: () => Date,
): Promise<"owner" | "editor">;
export async function fenceSharedChatAuthority(
  trx: Transaction<OwnerCollaborationDatabase>,
  scope: Selectable<CollaborationScopesTable>,
  context: AuthorizedCollaborationContext,
  actorId: string,
  action: SharedChatAction,
  clock: () => Date = () => new Date(),
): Promise<"owner" | "editor" | "viewer"> {
  if (scope.kind !== "chat" || scope.lifecycle !== "shared"
    || context.scopeId !== scope.id || context.resourceId !== scope.resource_id
    || context.ownerId !== scope.owner_id || context.actorId !== actorId
    || context.organizationId !== scope.organization_id || context.capability !== action
    || context.authorityRuntimeId !== scope.authority_runtime_id
    || context.authorityGeneration !== Number(scope.authority_generation)
    || (context.role === "owner" && actorId !== scope.owner_id)
    || (scope.membership_mode === "direct" && scope.parent_scope_id !== null)
    || (scope.membership_mode === "inherited" && scope.parent_scope_id !== context.membershipScopeId)
    || (action !== "read" && context.role === "viewer")) {
    throw new CollaborationAuthorizationError("forbidden", "Shared Chat authority changed");
  }
  const membershipScope = scope.membership_mode === "direct"
    ? scope
    : scope.parent_scope_id
      ? await trx.selectFrom("collaboration_scopes").selectAll()
        .where("id", "=", scope.parent_scope_id).forUpdate().executeTakeFirst()
      : undefined;
  if (!membershipScope || membershipScope.id !== context.membershipScopeId
    || membershipScope.lifecycle !== "shared"
    || membershipScope.owner_id !== scope.owner_id
    || membershipScope.organization_id !== scope.organization_id
    || membershipScope.authority_runtime_id !== scope.authority_runtime_id
    || (scope.membership_mode === "inherited" && membershipScope.kind !== "project")) {
    throw new CollaborationAuthorizationError("unavailable", "Shared Chat authority changed");
  }
  let currentRole: "owner" | "editor" | "viewer" | null;
  if (membershipScope.kind === "project") {
    // Fresh owner/requester organization membership was checked immediately before this
    // transaction by CollaborationAuthority. Project member/grant rows are historical and
    // must not be allowed to narrow or revive that organization-wide decision here.
    currentRole = actorId === membershipScope.owner_id ? "owner" : "editor";
  } else {
    const member = await trx.selectFrom("collaboration_members").selectAll()
      .where("scope_id", "=", membershipScope.id).where("actor_id", "=", actorId)
      .forUpdate().executeTakeFirst();
    const now = clock().getTime();
    const legacyRole = member?.status === "accepted" && member.dispositioned_at === null
      && (member.expires_at === null || new Date(member.expires_at).getTime() > now)
      && (actorId === membershipScope.owner_id || !await hasRetiredLegacyAuthority(trx, membershipScope.id))
      ? member.role : null;
    currentRole = legacyRole;
    if (!currentRole) {
    const grants = await trx.selectFrom("collaboration_grants").selectAll()
      .where("scope_id", "=", membershipScope.id)
      .where("state", "=", "active")
      .where((eb) => eb.or([
        eb("audience_kind", "=", "organization"),
        eb.and([eb("audience_kind", "=", "member"), eb("audience_actor_id", "=", actorId)]),
      ])).execute();
    let contributor = false;
    let viewer = false;
    for (const grant of grants) {
      if (grant.expires_at !== null && new Date(grant.expires_at).getTime() <= now) continue;
      if (grant.audience_kind === "organization") {
        const activation = await trx.selectFrom("collaboration_grant_activations").selectAll()
          .where("grant_id", "=", grant.id).where("actor_id", "=", actorId).executeTakeFirst();
        if (!isActivationCurrent(activation, context.membershipEvidenceEpoch)) continue;
      }
      if (grant.preset === "contributor") contributor = true;
      else viewer = true;
    }
      currentRole = contributor ? "editor" : viewer ? "viewer" : null;
    }
  }
  if (currentRole !== context.role) {
    throw new CollaborationAuthorizationError("forbidden", "Shared Chat authority changed");
  }
  // Revocation is a definitive denial; an otherwise still-authorized stale
  // context must obtain fresh evidence before any effect can commit.
  if (Number(scope.auth_epoch) !== (context.resourceAuthEpoch ?? context.authEpoch)
    || Number(membershipScope.auth_epoch) !== (context.membershipAuthEpoch ?? context.authEpoch)) {
    throw new CollaborationAuthorizationError("unavailable", "Shared Chat authority changed");
  }
  // Old scopes may have been published before Slack source protection existed.
  if (actorId !== scope.owner_id && await hasPrivateSlackChatMaterial(trx, scope.resource_id)) {
    throw new CollaborationAuthorizationError("forbidden", "Shared Chat authority changed");
  }
  return context.role;
}
