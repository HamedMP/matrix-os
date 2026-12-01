import { describe, expect, it, vi } from "vitest";
import {
  createLinearActorResolver, createOwnerOrganizationMemberLookup, LinearActorLookupError, type LinearActorDirectory,
} from "../../../../packages/platform/src/factory/linear/actors.js";
import { LinearApiError, type LinearAgentApi } from "../../../../packages/platform/src/factory/linear/api.js";
import type { LinearInstallationRow } from "../../../../packages/platform/src/factory/linear/repository.js";
import { ORG } from "./fixtures.js";

const OWNER = "user_owner";
const OWNER_LINEAR = "d1e2f3a4-5555-4b6c-8d7e-9f0a1b2c3d4e";
const NIMA_LINEAR = "c1d2e3f4-4444-4a5b-8c9d-0e1f2a3b4c5d";
const STRANGER_LINEAR = "e1f2a3b4-6666-4c7d-8e9f-0a1b2c3d4e5f";

function installation(overrides: Partial<LinearInstallationRow> = {}): LinearInstallationRow {
  return {
    organization_id: ORG, owner_id: OWNER, installed_by: OWNER, app_user_id: "app-user", owner_linear_user_id: null,
    organization_name: "Finna", encrypted_access_token: "sealed", encrypted_refresh_token: null, access_expires_at: null,
    state: "active", updated_at: new Date(), ...overrides,
  };
}

function setup(options: { emails?: Record<string, string | null>; failEmail?: boolean } = {}) {
  const emails: Record<string, string | null> = options.emails ?? {
    [OWNER_LINEAR]: "hamed@example.com", [NIMA_LINEAR]: "nima@example.com", [STRANGER_LINEAR]: "stranger@elsewhere.com",
  };
  const userEmail = vi.fn(async ({ userId }: { userId: string }) => {
    if (options.failEmail) throw new LinearApiError("unavailable");
    return emails[userId] ?? null;
  });
  const api = { userEmail } as unknown as LinearAgentApi;
  const recorded: Array<[string, string, string]> = [];
  const directory: LinearActorDirectory = {
    ownerEmail: vi.fn(async (ownerId: string) => (ownerId === OWNER ? "hamed@example.com" : null)),
    memberForEmail: vi.fn(async ({ email }: { ownerId: string; email: string }) => (email === "nima@example.com" ? "user_nima" : null)),
  };
  const resolver = createLinearActorResolver({
    api, directory, tokens: { accessToken: async () => "tok" },
    repository: { recordOwnerLinearUser: async (org, owner, linearUserId) => { recorded.push([org, owner, linearUserId]); } },
  });
  return { resolver, userEmail, directory, recorded };
}

describe("Linear author to Matrix actor", () => {
  it("maps the owner's stored Linear user to the owner without any lookup", async () => {
    const { resolver, userEmail, directory } = setup();
    const actor = await resolver.resolve(installation({ owner_linear_user_id: OWNER_LINEAR }), { linearUserId: OWNER_LINEAR, name: "Hamed", email: null });
    expect(actor).toBe(OWNER);
    expect(userEmail).not.toHaveBeenCalled();
    expect(directory.memberForEmail).not.toHaveBeenCalled();
  });

  it("maps the owner by email when the Linear user is not stored yet, and records it", async () => {
    const { resolver, recorded } = setup();
    expect(await resolver.resolve(installation(), { linearUserId: OWNER_LINEAR, name: "Hamed", email: null })).toBe(OWNER);
    expect(recorded).toEqual([[ORG, OWNER, OWNER_LINEAR]]);
  });

  it("maps a teammate by email to a member of the owner's organizations, fetching the email once", async () => {
    const { resolver, userEmail, directory } = setup();
    const nima = { linearUserId: NIMA_LINEAR, name: "Nima", email: null };
    expect(await resolver.resolve(installation(), nima)).toBe("user_nima");
    expect(await resolver.resolve(installation(), nima)).toBe("user_nima");
    expect(userEmail).toHaveBeenCalledTimes(1);
    expect(directory.memberForEmail).toHaveBeenCalledWith({ ownerId: OWNER, email: "nima@example.com" });
  });

  it("uses an email the payload already carries", async () => {
    const { resolver, userEmail } = setup();
    expect(await resolver.resolve(installation(), { linearUserId: NIMA_LINEAR, name: "Nima", email: "Nima@Example.com" })).toBe("user_nima");
    expect(userEmail).not.toHaveBeenCalled();
  });

  it("leaves strangers and missing authors unmapped", async () => {
    const { resolver } = setup();
    expect(await resolver.resolve(installation(), { linearUserId: STRANGER_LINEAR, name: "Eve", email: null })).toBeNull();
    expect(await resolver.resolve(installation(), null)).toBeNull();
    // A Linear user id that matches another owner's stored id is not this owner.
    expect(await resolver.resolve(installation({ owner_linear_user_id: OWNER_LINEAR }), { linearUserId: STRANGER_LINEAR, name: "Eve", email: null })).toBeNull();
  });
});

describe("Linear author lookup failures", () => {
  it("throws instead of mapping a member whose email lookup failed to no one", async () => {
    const failing = setup({ failEmail: true });
    await expect(failing.resolver.resolve(installation(), { linearUserId: NIMA_LINEAR, name: "Nima", email: null }))
      .rejects.toBeInstanceOf(LinearActorLookupError);
  });

  it("throws when the organization directory is unavailable", async () => {
    const { resolver, directory } = setup();
    vi.mocked(directory.memberForEmail).mockRejectedValueOnce(new Error("connection terminated"));
    await expect(resolver.resolve(installation(), { linearUserId: NIMA_LINEAR, name: "Nima", email: "nima@example.com" }))
      .rejects.toBeInstanceOf(LinearActorLookupError);
  });
});

describe("Owner organization member lookup by email", () => {
  const organizations = async () => ["org_a", "org_b"];

  it("returns the single current member with that email", async () => {
    const lookup = createOwnerOrganizationMemberLookup({
      listOrganizationIds: organizations,
      findMembersByEmail: async () => [{ organizationId: "org_b", actorId: "user_nima" }],
      isCurrentMember: async ({ actorId }) => actorId === "user_nima",
    });
    expect(await lookup({ ownerId: OWNER, email: "nima@example.com" })).toBe("user_nima");
  });

  it("refuses ex-members and an email that names two different people", async () => {
    const stale = createOwnerOrganizationMemberLookup({
      listOrganizationIds: organizations,
      findMembersByEmail: async () => [{ organizationId: "org_a", actorId: "user_gone" }],
      isCurrentMember: async () => false,
    });
    expect(await stale({ ownerId: OWNER, email: "gone@example.com" })).toBeNull();
    const ambiguous = createOwnerOrganizationMemberLookup({
      listOrganizationIds: organizations,
      findMembersByEmail: async () => [{ organizationId: "org_a", actorId: "user_one" }, { organizationId: "org_b", actorId: "user_two" }],
      isCurrentMember: async () => true,
    });
    expect(await ambiguous({ ownerId: OWNER, email: "shared@example.com" })).toBeNull();
    // A search that hit its bound may have missed a second person with the same email.
    const truncated = createOwnerOrganizationMemberLookup({
      listOrganizationIds: organizations,
      findMembersByEmail: async ({ limit }) => Array.from({ length: limit }, (_, index) => ({ organizationId: `org_${index}`, actorId: "user_one" })),
      isCurrentMember: async () => true,
    });
    expect(await truncated({ ownerId: OWNER, email: "shared@example.com" })).toBeNull();
    const none = createOwnerOrganizationMemberLookup({
      listOrganizationIds: async () => [], findMembersByEmail: vi.fn(async () => []), isCurrentMember: async () => true,
    });
    expect(await none({ ownerId: OWNER, email: "nima@example.com" })).toBeNull();
  });
});
