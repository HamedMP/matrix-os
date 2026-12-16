/**
 * `orgOwnership.blockingOrgs(actorId)` (spec 2789 §10 Produces, consumed by
 * WS-15 LC-22 delete account). An organization blocks account deletion while
 * the actor is its only admin and someone else is still a member: deleting
 * the account would leave those members with no admin. A one-person org
 * never blocks (it is deleted with the account).
 */
import type { PlatformOrganizationRepository } from "./repository.js";
import { MEMBERSHIP_PAGE_LIMIT } from "./repository.js";

export interface BlockingOrganization {
  organizationId: string;
  name: string;
  reason: "last_admin";
}

export interface OrgOwnership {
  blockingOrgs(actorId: string): Promise<BlockingOrganization[]>;
}

type OwnershipRepository = Pick<PlatformOrganizationRepository, "listOrganizationsForActor" | "listMembers">;

export function createOrgOwnership(repository: OwnershipRepository): OrgOwnership {
  return {
    async blockingOrgs(actorId) {
      const blocking: BlockingOrganization[] = [];
      for (const entry of await repository.listOrganizationsForActor(actorId)) {
        if (entry.organization.lifecycle !== "active" || entry.membership.role !== "org:admin") continue;
        let afterActorId: string | undefined;
        let admins = 0;
        let others = 0;
        do {
          const page = await repository.listMembers(entry.organization.organizationId, {
            limit: MEMBERSHIP_PAGE_LIMIT,
            ...(afterActorId ? { afterActorId } : {}),
          });
          for (const member of page.members) {
            if (member.role === "org:admin") admins += 1;
            if (member.actorId !== actorId) others += 1;
          }
          afterActorId = admins > 1 ? undefined : page.nextActorId;
        } while (afterActorId);
        if (admins <= 1 && others > 0) {
          blocking.push({ organizationId: entry.organization.organizationId, name: entry.organization.name, reason: "last_admin" });
        }
      }
      return blocking;
    },
  };
}
