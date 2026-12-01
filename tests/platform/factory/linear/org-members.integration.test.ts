import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOwnerOrganizationMemberLookup } from "../../../../packages/platform/src/factory/linear/index.js";
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from "../../../../packages/platform/src/organizations/database.js";
import { PlatformOrganizationRepository } from "../../../../packages/platform/src/organizations/repository.js";

let db: Kysely<OrganizationPlatformDatabase>;
let repository: PlatformOrganizationRepository;
const at = new Date("2026-11-29T10:00:00Z");

async function member(organizationId: string, actorId: string, email: string, state: "active" | "removed" = "active") {
  await repository.applyMembership({
    organizationId, actorId, membershipId: `orgmem_${actorId}_${organizationId}`, role: "org:member", sourceUpdatedAt: at, state,
    profile: { email, observedAt: at },
  });
}

beforeEach(async () => {
  const instance = await KyselyPGlite.create();
  db = new Kysely({ dialect: instance.dialect });
  await bootstrapPlatformOrganizationDatabase(db);
  repository = new PlatformOrganizationRepository(db);
  for (const organizationId of ["org_team", "org_other"]) {
    await repository.applyOrganization({ organizationId, name: organizationId, slug: organizationId.replace("_", "-"), aiSubmission: "members", sourceUpdatedAt: at });
  }
  await member("org_team", "user_owner", "hamed@example.com");
  await member("org_team", "user_nima", "Nima@Example.com");
  await member("org_team", "user_gone", "gone@example.com", "removed");
  await member("org_other", "user_outsider", "outsider@example.com");
});
afterEach(async () => { await db.destroy(); });

describe("Linear teammate lookup over the platform organization tables", () => {
  it("finds an active member of the owner's organizations by email, case-insensitively, and nobody else", async () => {
    const lookup = createOwnerOrganizationMemberLookup({
      listOrganizationIds: async (ownerId) => (await repository.listOrganizationsForActor(ownerId)).map((row) => row.organization.organizationId),
      findMembersByEmail: (input) => repository.findActiveMembersByEmail(input),
      isCurrentMember: async () => true,
    });
    expect(await lookup({ ownerId: "user_owner", email: "nima@example.com" })).toBe("user_nima");
    // Removed members and members of organizations the owner is not in do not count.
    expect(await lookup({ ownerId: "user_owner", email: "gone@example.com" })).toBeNull();
    expect(await lookup({ ownerId: "user_owner", email: "outsider@example.com" })).toBeNull();
    expect(await lookup({ ownerId: "user_nobody", email: "nima@example.com" })).toBeNull();
  });

  // Fault detected: the linked-accounts directory gave a listed person an organization they had left, or another
  // actor's membership, so Slack link status was checked against the wrong organizations.
  it("lists only active memberships of the given actors in the given organizations", async () => {
    expect(await repository.listActiveMembershipsAmong({
      organizationIds: ["org_team", "org_other"], actorIds: ["user_owner", "user_gone", "user_outsider"],
    })).toEqual([
      { organizationId: "org_other", actorId: "user_outsider" },
      { organizationId: "org_team", actorId: "user_owner" },
    ]);
    expect(await repository.listActiveMembershipsAmong({ organizationIds: [], actorIds: ["user_owner"] })).toEqual([]);
  });
});
