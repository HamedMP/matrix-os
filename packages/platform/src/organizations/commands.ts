/**
 * Idempotent application of verified Clerk organization events (S03 / T016).
 *
 * One transaction covers the inbox dedupe row, the organization upsert and
 * the membership change, so a redelivered event is a no-op and a same-id
 * event with a different payload is refused as a conflict. Ended memberships
 * are returned so the control authority can fence them; the webhook alone
 * never produces fresh positive authority (the projection requires upstream
 * verification for that).
 */
import { createHash } from "node:crypto";
import type { OrganizationInboxOutcome } from "./database.js";
import type { EndedMembership, PlatformOrganizationRepository } from "./repository.js";
import type { ClerkOrganizationSourceEvent } from "./roles.js";

export type OrganizationEventOutcome = OrganizationInboxOutcome | "conflict";

export interface OrganizationEventResult {
  outcome: OrganizationEventOutcome;
  membershipEpoch?: number;
  endedMemberships: EndedMembership[];
}

export function hashOrganizationEvent(event: ClerkOrganizationSourceEvent): string {
  return createHash("sha256").update(JSON.stringify({
    type: event.type,
    organization: { ...event.organization, sourceUpdatedAt: event.organization.sourceUpdatedAt.toISOString() },
    membership: event.membership ? { ...event.membership, sourceUpdatedAt: event.membership.sourceUpdatedAt.toISOString() } : null,
  })).digest("hex");
}

/**
 * Lets another package act on a membership in the transaction that projects it as active (WS-11
 * invites, spec 2789 R-17). `prepare` runs before the transaction and may call Clerk; if it throws,
 * nothing is applied and the delivery is retried. `apply` gets the transaction and must not call out.
 * `committed` runs after the commit, best effort.
 */
export interface MembershipProjectionHook {
  prepare(input: { organizationId: string; actorId: string }): Promise<unknown>;
  apply(transaction: PlatformOrganizationRepository["executor"], input: { organizationId: string; actorId: string; membershipId: string; created: boolean; prepared: unknown }): Promise<void>;
  committed?(organizationId: string): Promise<void>;
}

export async function applyClerkOrganizationEvent(
  repository: PlatformOrganizationRepository,
  event: ClerkOrganizationSourceEvent,
  options: { payloadHash?: string; hook?: MembershipProjectionHook } = {},
): Promise<OrganizationEventResult> {
  const payloadHash = options.payloadHash ?? hashOrganizationEvent(event);
  const joined = event.membership && event.type !== "organizationMembership.deleted" ? event.membership : undefined;
  const hook = joined ? options.hook : undefined;
  const prepared = hook && joined ? await hook.prepare({ organizationId: event.organization.organizationId, actorId: joined.actorId }) : undefined;
  const result = await repository.transaction(async (repo) => {
    const inbox = await repo.recordInboxEvent({ eventId: event.eventId, eventType: event.type, payloadHash });
    if (inbox !== "new") return { outcome: inbox, endedMemberships: [] };
    const applied = await applyEvent(repo, event);
    if (hook && joined && applied.outcome !== "stale") {
      await hook.apply(repo.executor, {
        organizationId: event.organization.organizationId, actorId: joined.actorId, membershipId: joined.membershipId,
        created: event.type === "organizationMembership.created", prepared,
      });
    }
    await repo.markInboxOutcome(event.eventId, applied.outcome === "conflict" ? "failed" : applied.outcome);
    return applied;
  });
  await hook?.committed?.(event.organization.organizationId).catch((error: unknown) => {
    console.warn("[organizations] membership hook follow-up failed", error instanceof Error ? error.name : "UnknownError");
  });
  return result;
}

async function applyEvent(repo: PlatformOrganizationRepository, event: ClerkOrganizationSourceEvent): Promise<OrganizationEventResult> {
  const organization = await repo.applyOrganization(event.organization);
  if (event.type === "organization.deleted") {
    const ended = await repo.tombstoneAllMemberships(organization.organizationId, event.organization.sourceUpdatedAt);
    const current = await repo.getOrganization(organization.organizationId);
    return { outcome: "applied", membershipEpoch: current?.membershipEpoch, endedMemberships: ended };
  }
  if (!event.membership) {
    const applied = organization.sourceUpdatedAt.getTime() === event.organization.sourceUpdatedAt.getTime();
    return { outcome: applied ? "applied" : "stale", membershipEpoch: organization.membershipEpoch, endedMemberships: [] };
  }
  const result = await repo.applyMembership({
    ...event.membership,
    organizationId: organization.organizationId,
    state: event.type === "organizationMembership.deleted" ? "removed" : "active",
  });
  return {
    outcome: result.outcome,
    membershipEpoch: result.membershipEpoch,
    endedMemberships: result.ended ? [{ organizationId: organization.organizationId, actorId: event.membership.actorId }] : [],
  };
}
