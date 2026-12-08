import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClerkOrganizationUpstreamClient } from "../../packages/platform/src/organizations/clerk-resolver.js";
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from "../../packages/platform/src/organizations/database.js";
import { PlatformOrganizationRepository } from "../../packages/platform/src/organizations/repository.js";
import { createOrganizationMembershipProjection, type ClerkOrganizationUpstream } from "../../packages/platform/src/organizations/projection.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "./platform-db-test-helper.js";

const org = "org_2proj00000000000000000001";
const other = "org_2proj00000000000000000002";
const member = "user_member0000000000000000";
const outsider = "user_outsider00000000000000";

function snapshot(organizationId: string, members: string[], updatedAt = 1_000) {
  return {
    organization: { organizationId, name: "Org", slug: "org", aiSubmission: "members" as const, sourceUpdatedAt: new Date(updatedAt) },
    members: members.map((actorId) => ({ membershipId: `orgmem_${actorId}`, actorId, role: "org:member", sourceUpdatedAt: new Date(updatedAt) })),
  };
}

describe("organization membership projection (T016/T019)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<OrganizationPlatformDatabase>;
  let repository: PlatformOrganizationRepository;
  let clock: Date;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<OrganizationPlatformDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    repository = new PlatformOrganizationRepository(db, { now: () => clock });
    clock = new Date("2026-09-20T12:00:00.000Z");
  });

  afterEach(async () => destroyTestPlatformDb(fixture.db));

  it("anchors evidence expiry to the upstream request start and never to receipt time", async () => {
    const upstream: ClerkOrganizationUpstream = { listMembers: async () => snapshot(org, [member]) };
    const projection = createOrganizationMembershipProjection({ repository, upstream, now: () => clock });
    await projection.reconcile(org);
    const started = new Date(clock.getTime() - 4_000);
    const assertion = await projection.assert({ organizationId: org, actorId: member, requestStartedAt: started });
    expect(assertion).toMatchObject({ member: true, aiSubmission: "members", requestStartedAt: started });
    expect(assertion.expiresAt.getTime()).toBe(started.getTime() + 20_000);
    expect((await projection.assert({ organizationId: org, actorId: outsider, requestStartedAt: started })).member).toBe(false);
    expect((await projection.assert({ organizationId: other, actorId: member, requestStartedAt: started })).member).toBe(false);
    await projection.shutdown();
  });

  it("coalesces concurrent reconciliations of one organization into a single upstream call", async () => {
    const listMembers = vi.fn(async () => snapshot(org, [member]));
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers }, now: () => clock });
    await Promise.all([projection.reconcile(org), projection.reconcile(org), projection.reconcile(org)]);
    expect(listMembers).toHaveBeenCalledTimes(1);
    await projection.shutdown();
  });

  it("discovers memberships that predate the webhook before confirming an actor has no organizations", async () => {
    const listOrganizationsForActor = vi.fn(async () => [org]);
    const listMembers = vi.fn(async () => snapshot(org, [member]));
    const projection = createOrganizationMembershipProjection({
      repository,
      upstream: { listMembers, listOrganizationsForActor },
      now: () => clock,
    });

    await expect(projection.discoverOrganizationsForActor(member)).resolves.toEqual({ complete: true });
    expect(listOrganizationsForActor).toHaveBeenCalledWith(member);
    expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(true);
    await projection.shutdown();
  });

  it("does not confirm an empty organization list when Clerk discovery is unavailable", async () => {
    const projection = createOrganizationMembershipProjection({
      repository,
      upstream: { listMembers: async () => snapshot(org, [member]) },
      now: () => clock,
    });

    await expect(projection.discoverOrganizationsForActor(member)).resolves.toEqual({ complete: false });
    await projection.shutdown();
  });

  it("does not mark discovery complete when the projected membership scan is capped", async () => {
    vi.spyOn(repository, "listOrganizationsForActorPage").mockResolvedValue({
      organizations: [],
      complete: false,
    });
    const projection = createOrganizationMembershipProjection({
      repository,
      upstream: {
        listOrganizationsForActor: async () => [],
        listMembers: async () => snapshot(org, [member]),
      },
      now: () => clock,
    });

    await expect(projection.discoverOrganizationsForActor(member)).resolves.toEqual({ complete: false });
    await projection.shutdown();
  });

  it("tombstones members missing from the upstream snapshot and reports them as ended", async () => {
    let members = [member, outsider];
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers: async () => snapshot(org, members, 2_000) }, now: () => clock });
    await projection.reconcile(org);
    members = [member];
    const result = await projection.reconcile(org);
    expect(result.endedMemberships).toEqual([{ organizationId: org, actorId: outsider }]);
    expect((await repository.getMembership({ organizationId: org, actorId: outsider }))?.state).toBe("removed");
    expect(await repository.describeRevocationIntents({ organizationId: org, actorId: outsider })).toMatchObject([{ denialId: null, deadLetter: false }]);
    await projection.shutdown();
  });

  it("keeps a member skipped by a Clerk roster page while revoking a confirmed departure", async () => {
    let changingRoster = false;
    const membership = (actorId: string) => ({
      id: `orgmem_${actorId}`, role: "org:member", updated_at: 2_000, public_user_data: { user_id: actorId },
    });
    const requests: URL[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requests.push(url);
      if (url.pathname === `/v1/organizations/${org}`) return Response.json({ id: org, name: "Org", updated_at: 2_000 });
      if (url.searchParams.has("user_id")) return Response.json({ data: [membership(member)], total_count: 1 });
      if (!changingRoster) return Response.json({ data: [membership(member), membership(outsider)], total_count: 2 });
      if (url.searchParams.get("offset") === "0") {
        return Response.json({
          data: Array.from({ length: 100 }, (_, index) => membership(`user_${String(index).padStart(24, "0")}`)),
          total_count: 101,
        });
      }
      // The first actor leaves before offset 100 is read, shifting the retained actor backwards.
      return Response.json({ data: [], total_count: 100 });
    }) as unknown as typeof fetch;
    const onMembershipEnded = vi.fn();
    const upstream = new ClerkOrganizationUpstreamClient({ secretKey: "sk_test_x", fetchImpl, now: () => clock });
    const projection = createOrganizationMembershipProjection({ repository, upstream, onMembershipEnded, now: () => clock });
    try {
      await projection.reconcile(org);
      requests.length = 0;
      changingRoster = true;
      clock = new Date(clock.getTime() + 1_000);
      expect(await projection.reconcile(org)).toEqual({ verified: true, endedMemberships: [{ organizationId: org, actorId: outsider }] });
      expect(requests.map((url) => url.searchParams.get("offset"))).toEqual([null, "0", "100", null]);
      expect(requests.at(-1)?.searchParams.getAll("user_id")).toEqual([member, outsider]);
      expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(true);
      expect(await repository.describeRevocationIntents({ organizationId: org, actorId: member })).toEqual([]);
      expect(onMembershipEnded).toHaveBeenCalledExactlyOnceWith([{ organizationId: org, actorId: outsider }], expect.any(Number));
    } finally { await projection.shutdown(); }
  });

  it.each([false, true])("uses the exact absence check time for a membership updated during the roster scan (provider clock ahead: %s)", async (providerAhead) => {
    let omitted = false;
    const projection = createOrganizationMembershipProjection({
      repository, now: () => clock, upstream: {
        listMembers: async () => {
          if (!omitted) return snapshot(org, [member]);
          clock = new Date(clock.getTime() + 1_000);
          await repository.applyMembership({
            organizationId: org, actorId: member, membershipId: `orgmem_${member}`,
            state: "active", role: "org:admin", sourceUpdatedAt: new Date(clock.getTime() + (providerAhead ? 500 : 0)),
          });
          return snapshot(org, []);
        },
        listMembersForActors: async () => [],
      },
    });
    try {
      await projection.reconcile(org);
      clock = new Date(clock.getTime() + 1_000);
      omitted = true;
      const result = await projection.reconcile(org);
      expect(result.verified).toBe(!providerAhead);
      if (providerAhead) expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(false);
      else expect((await repository.getMembership({ organizationId: org, actorId: member }))?.state).toBe("removed");
    } finally { await projection.shutdown(); }
  });

  it("does not end a replacement membership projected during an absence lookup", async () => {
    let members = [member];
    const listMembersForActors = vi.fn(async () => {
      await repository.applyMembership({
        organizationId: org, actorId: member, membershipId: "orgmem_replacement",
        role: "org:member", state: "active", sourceUpdatedAt: new Date(3_000),
      });
      return [];
    });
    const upstream = { listMembers: async () => snapshot(org, members, 2_000), listMembersForActors };
    const projection = createOrganizationMembershipProjection({ repository, upstream, now: () => clock });
    try {
      await projection.reconcile(org);
      const verifiedAt = (await repository.getOrganization(org))?.verifiedAt;
      members = [];
      clock = new Date(clock.getTime() + 1_000);
      expect(await projection.reconcile(org)).toEqual({ verified: false, endedMemberships: [] });
      expect(await repository.getMembership({ organizationId: org, actorId: member })).toMatchObject({
        state: "active", membershipId: "orgmem_replacement",
      });
      expect((await repository.getOrganization(org))?.verifiedAt).toEqual(verifiedAt);
    } finally { await projection.shutdown(); }
  });

  it("refreshes only recently active organizations on the recurring timer, bounded and LRU-evicted", async () => {
    vi.useFakeTimers();
    try {
      const listMembers = vi.fn(async (organizationId: string) => snapshot(organizationId, [member]));
      const projection = createOrganizationMembershipProjection({
        repository, upstream: { listMembers }, now: () => clock, refreshIntervalMs: 10_000, maxTrackedOrganizations: 2, startTimers: true,
      });
      projection.touch(org);
      projection.touch(other);
      projection.touch("org_2proj00000000000000000003");
      await vi.advanceTimersByTimeAsync(10_000);
      const called = listMembers.mock.calls.map((call) => call[0]).sort();
      expect(called).toEqual([other, "org_2proj00000000000000000003"]);
      await projection.shutdown();
      listMembers.mockClear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(listMembers).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers isCurrentMember for the identifier resolver with the same freshness rule", async () => {
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers: async () => snapshot(org, [member]) }, now: () => clock });
    expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(false);
    await projection.reconcile(org);
    expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(true);
    expect(await projection.isCurrentMember({ organizationId: org, actorId: outsider })).toBe(false);
    await projection.shutdown();
  });

  it.each(["retained", "removed", "upstream unavailable"])("refreshes an idle known membership before answering: %s", async (scenario) => {
    let first = true;
    const listMembers = vi.fn(async () => {
      if (!first && scenario === "upstream unavailable") throw new Error("upstream unavailable");
      return snapshot(org, first || scenario === "retained" ? [member] : [], first ? 1_000 : 2_000);
    });
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers }, now: () => clock });
    try {
      await projection.reconcile(org);
      first = false;
      clock = new Date(clock.getTime() + 60_001);
      expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(scenario === "retained");
      expect(listMembers).toHaveBeenCalledTimes(2);
      if (scenario === "removed") expect((await repository.getMembership({ organizationId: org, actorId: member }))?.state).toBe("removed");
      if (scenario === "upstream unavailable") expect((await repository.getOrganization(org))?.verifiedAt?.getTime()).toBe(clock.getTime() - 60_001);
    } finally { await projection.shutdown(); }
  });

  it("backs off sequential failed stale reads without extending evidence, then retries", async () => {
    let unavailable = false;
    const listMembers = vi.fn(async () => {
      if (unavailable) throw new Error("upstream unavailable");
      return snapshot(org, [member], unavailable ? 2_000 : 1_000);
    });
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers }, now: () => clock });
    try {
      await projection.reconcile(org);
      const verifiedAt = (await repository.getOrganization(org))!.verifiedAt!.getTime();
      unavailable = true;
      clock = new Date(clock.getTime() + 60_001);
      for (let index = 0; index < 3; index++) expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(false);
      expect(listMembers).toHaveBeenCalledTimes(2);
      expect((await repository.getOrganization(org))!.verifiedAt!.getTime()).toBe(verifiedAt);
      unavailable = false;
      clock = new Date(clock.getTime() + 10_001);
      expect(await projection.isCurrentMember({ organizationId: org, actorId: member })).toBe(true);
      expect(listMembers).toHaveBeenCalledTimes(3);
    } finally { await projection.shutdown(); }
  });

  it("does not perform upstream lookups for unknown organizations or unrelated actors", async () => {
    const listMembers = vi.fn(async () => snapshot(org, [member]));
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers }, now: () => clock });
    try {
      await projection.reconcile(org);
      listMembers.mockClear();
      clock = new Date(clock.getTime() + 60_001);
      expect(await projection.isCurrentMember({ organizationId: org, actorId: outsider })).toBe(false);
      expect(await projection.isCurrentMember({ organizationId: other, actorId: member })).toBe(false);
      expect(listMembers).not.toHaveBeenCalled();
    } finally { await projection.shutdown(); }
  });

  it("reports exhausted capacity as unavailable instead of denying a known member", async () => {
    await repository.reconcileOrganization(snapshot(org, [member]), new Date(clock.getTime() - 60_001));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const listMembers = vi.fn(async (id: string) => { await gate; return snapshot(id, []); });
    const projection = createOrganizationMembershipProjection({ repository, upstream: { listMembers }, now: () => clock });
    const pending = Array.from({ length: 64 }, (_, index) => projection.reconcile(`org_pool${String(index).padStart(20, "0")}`));
    try {
      await expect(projection.isCurrentMember({ organizationId: org, actorId: member })).rejects.toThrow("Organization refresh unavailable");
    } finally { release(); await Promise.all(pending); await projection.shutdown(); }
  });

  it("denies everything when no upstream is configured", async () => {
    const projection = createOrganizationMembershipProjection({ repository, now: () => clock });
    await repository.applyOrganization({ organizationId: org, name: "Org", slug: "org", aiSubmission: "owner_only", sourceUpdatedAt: new Date(1) });
    await repository.applyMembership({ organizationId: org, membershipId: "orgmem_x", actorId: member, role: "org:member", sourceUpdatedAt: new Date(1), state: "active" });
    await expect(projection.reconcile(org)).resolves.toMatchObject({ verified: false });
    expect(await projection.assert({ organizationId: org, actorId: member, requestStartedAt: clock })).toMatchObject({ member: false, aiSubmission: "owner_only" });
    await projection.shutdown();
  });
});
