import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CreateEmailInvitesResultSchema,
  CreateInviteLinkResultSchema,
  OrganizationGroupListSchema,
  OrganizationGroupSchema,
  OrganizationInviteListSchema,
  OrganizationInviteSchema,
} from "../../../packages/contracts/src/team-org.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { hashInviteCode } from "../../../packages/platform/src/team/invite-codes.js";
import type { TeamInviteUpstream } from "../../../packages/platform/src/team/invites.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const org = "org_2invt00000000000000000001";
const admin = "user_admin00000000000000000";
const member = "user_member0000000000000000";

describe("Team groups and invites (spec 2789 A2)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let actor: string;
  let env: NodeJS.ProcessEnv;
  let upstream: TeamInviteUpstream & { createInvitation: ReturnType<typeof vi.fn>; revokeInvitation: ReturnType<typeof vi.fn> };
  let logs: string[];
  let extraMembers: string[];
  let clerkDown = false;

  beforeEach(async () => {
    clerkDown = false;
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    extraMembers = [];
    clock = new Date("2026-12-08T02:00:00.000Z");
    const repository = new PlatformOrganizationRepository(db, { now: () => clock });
    projection = createOrganizationMembershipProjection({
      repository,
      now: () => clock,
      upstream: {
        listOrganizationsForActor: async () => [org],
        listMembers: async () => {
          if (clerkDown) throw new Error("Clerk upstream responded 503");
          return {
            organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
            members: [admin, member, ...extraMembers].map((actorId) => ({ membershipId: `orgmem_${actorId}`, actorId, role: actorId === admin ? "org:admin" : "org:member", sourceUpdatedAt: new Date(1_000) })),
          };
        },
      },
    });
    await projection.reconcile(org);
    actor = admin;
    env = { MATRIX_FLAGS: "all", MATRIX_APP_ORIGIN: "https://app.matrix-os.com" };
    let next = 0;
    upstream = {
      createInvitation: vi.fn(async () => ({ invitationId: `orginv_${++next}` })),
      revokeInvitation: vi.fn(async () => undefined),
    };
    logs = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env, db, organizations: { repository: new PlatformOrganizationRepository(db, { now: () => clock }), projection },
      resolveActor: async () => actor, inviteUpstream: upstream, now: () => clock,
    });
    return {
      composition,
      call: (method: string, path: string, body?: unknown) => composition.routes.request(path, {
        method,
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } }),
      }),
    };
  }

  describe("groups", () => {
    it("creates a group once per name, case-insensitively", async () => {
      const { call } = await app();
      const first = await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" });
      const second = await call("POST", `/api/organizations/${org}/groups`, { name: "finance" });
      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(OrganizationGroupSchema.parse(await second.json()).groupId).toBe(OrganizationGroupSchema.parse(await first.json()).groupId);
      const list = OrganizationGroupListSchema.parse(await (await call("GET", `/api/organizations/${org}/groups`)).json());
      expect(list.groups.map((group) => group.name)).toEqual(["Finance"]);
    });

    it("holds the 200-group cap", async () => {
      await db.insertInto("organization_groups").values(Array.from({ length: 200 }, (_, index) => ({
        group_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, organization_id: org, name: `G${index}`, created_by: admin,
      }))).execute();
      const { call } = await app();
      expect((await call("POST", `/api/organizations/${org}/groups`, { name: "One more" })).status).toBe(409);
    });

    it("renames only at the current revision and deletes idempotently", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Ops" })).json());
      expect((await call("PATCH", `/api/organizations/${org}/groups/${group.groupId}`, { name: "Ops team", revision: group.revision })).status).toBe(200);
      expect((await call("PATCH", `/api/organizations/${org}/groups/${group.groupId}`, { name: "Stale", revision: group.revision })).status).toBe(409);
      expect((await call("DELETE", `/api/organizations/${org}/groups/${group.groupId}`)).status).toBe(200);
      expect((await call("DELETE", `/api/organizations/${org}/groups/${group.groupId}`)).status).toBe(200);
      const list = OrganizationGroupListSchema.parse(await (await call("GET", `/api/organizations/${org}/groups`)).json());
      expect(list.groups).toEqual([]);
    });

    it("adds only active members and counts them", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Ops" })).json());
      expect((await call("PUT", `/api/organizations/${org}/groups/${group.groupId}/members/${member}`)).status).toBe(200);
      expect((await call("PUT", `/api/organizations/${org}/groups/${group.groupId}/members/user_stranger000000000000`)).status).toBe(404);
      const list = OrganizationGroupListSchema.parse(await (await call("GET", `/api/organizations/${org}/groups`)).json());
      expect(list.groups[0]).toMatchObject({ memberCount: 1, memberActorIds: [member] });
    });

    it("lets members read groups but not change them", async () => {
      actor = member;
      const { call } = await app();
      expect((await call("GET", `/api/organizations/${org}/groups`)).status).toBe(200);
      expect((await call("POST", `/api/organizations/${org}/groups`, { name: "Mine" })).status).toBe(403);
    });
  });

  describe("email invites", () => {
    it("creates pending invites with role and groups, sending each through Clerk with the join page", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
      const response = await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["Ava@Northwind.test", "leo@northwind.test"], role: "org:member", groupIds: [group.groupId] });
      expect(response.status).toBe(201);
      const result = CreateEmailInvitesResultSchema.parse(await response.json());
      expect(result.invites.map((invite) => [invite.kind === "email" && invite.emailAddress, invite.status, invite.groupIds])).toEqual(
        expect.arrayContaining([["ava@northwind.test", "pending", [group.groupId]], ["leo@northwind.test", "pending", [group.groupId]]]),
      );
      expect(upstream.createInvitation).toHaveBeenCalledTimes(2);
      const redirectUrl = upstream.createInvitation.mock.calls[0]![0].redirectUrl as string;
      expect(redirectUrl).toMatch(/^https:\/\/app\.matrix-os\.com\/join\/[0-9A-Za-z]{22}$/);
      // Only the hash is stored, and the code never reaches a log line.
      const code = redirectUrl.split("/").pop()!;
      const stored = await db.selectFrom("organization_invites").selectAll().execute();
      expect(stored.some((row) => Buffer.compare(row.code_hash, hashInviteCode(code)) === 0)).toBe(true);
      expect(JSON.stringify(stored.map((row) => ({ ...row, code_hash: null })))).not.toContain(code);
      expect(logs.join("\n")).not.toContain(code);
    });

    it("copied links and Clerk's emailed redirect use the app origin, never the API host in PLATFORM_PUBLIC_URL (codex #4128 r3 P0-1)", async () => {
      for (const [appUrl, apiUrl] of [["https://app.matrix-os.com", "https://api.matrix-os.com"], ["https://app.preview.matrix-os.dev", "https://api.preview.matrix-os.dev"]] as const) {
        // The Cloud Run shape: the app URL the shell is built with, and the platform's own (API) URL.
        env = { MATRIX_FLAGS: "all", NEXT_PUBLIC_MATRIX_APP_URL: appUrl, PLATFORM_PUBLIC_URL: apiUrl };
        const { call } = await app();
        const link = CreateInviteLinkResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invite-links`, {})).json());
        expect(link.url.slice(0, link.url.lastIndexOf("/"))).toBe(`${appUrl}/join`);
        const sent = upstream.createInvitation.mock.calls.length;
        expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: [`leo${sent}@northwind.test`], role: "org:member" })).status).toBe(201);
        const redirectUrl = upstream.createInvitation.mock.calls[sent]![0].redirectUrl as string;
        expect(redirectUrl.slice(0, redirectUrl.lastIndexOf("/"))).toBe(`${appUrl}/join`);
      }
    });

    it("refuses a second pending invite for the same email", async () => {
      const { call } = await app();
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      const again = await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["AVA@northwind.test"], role: "org:admin" });
      expect(again.status).toBe(409);
    });

    it("shows a Clerk failure as Not sent without echoing provider text", async () => {
      upstream.createInvitation.mockRejectedValueOnce(new Error("Clerk upstream responded 500 secret-detail"));
      const { call } = await app();
      const response = await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      const body = await response.text();
      expect(body).not.toContain("secret-detail");
      expect(CreateEmailInvitesResultSchema.parse(JSON.parse(body)).invites[0]!.status).toBe("not_sent");
    });

    it("refuses a batch that would pass 2,000 members plus pending invites", async () => {
      extraMembers = Array.from({ length: 1997 }, (_, index) => `user_bulk${index}`);
      await projection.reconcile(org);
      const { call } = await app();
      const refused = await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["a@x.test", "b@x.test"], role: "org:member" });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: "At the 2,000-member limit" });
      expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["a@x.test"], role: "org:member" })).status).toBe(201);
    }, 60_000);

    it("enforces admin, body limits and payload schemas", async () => {
      const { call } = await app();
      expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["a@x.test"], role: "org:owner" })).status).toBe(422);
      expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["a@x.test"], role: "org:member", extra: 1 })).status).toBe(422);
      expect((await call("POST", `/api/organizations/${org}/invites`, "x".repeat(20_000))).status).toBe(413);
      expect((await call("DELETE", `/api/organizations/${org}/invites/00000000-0000-4000-8000-000000000001`, "xx")).status).toBe(413);
      actor = member;
      expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["a@x.test"], role: "org:member" })).status).toBe(403);
      expect((await call("GET", `/api/organizations/${org}/invites`)).status).toBe(403);
    });
  });

  describe("revoke, undo and resend", () => {
    it("revokes at once and lets Undo restore the same invite exactly once inside the window", async () => {
      const { call } = await app();
      const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" })).json()).invites;
      const revoked = await (await call("DELETE", `/api/organizations/${org}/invites/${invite!.inviteId}`)).json() as { revision: number };
      expect(upstream.revokeInvitation).toHaveBeenCalledWith(org, "orginv_1");
      const restored = await call("POST", `/api/organizations/${org}/invites/${invite!.inviteId}/undo-revoke`, { revision: revoked.revision });
      expect(restored.status).toBe(200);
      expect(OrganizationInviteSchema.parse(await restored.json())).toMatchObject({ inviteId: invite!.inviteId, status: "pending" });
      // A second undo at the old revision loses.
      expect((await call("POST", `/api/organizations/${org}/invites/${invite!.inviteId}/undo-revoke`, { revision: revoked.revision })).status).toBe(409);
    });

    it("keeps a Clerk invitation revoke that failed and retries it, on a repeated revoke and in the sweeper (#4128 P0-2)", async () => {
      const { call, composition } = await app();
      const invites = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test", "leo@northwind.test"], role: "org:member" })).json()).invites;
      const pending = () => db.selectFrom("organization_clerk_cleanups").select(["kind", "target_id", "attempts"]).where("state", "=", "pending").orderBy("target_id").execute();
      upstream.revokeInvitation.mockRejectedValue(new Error("Clerk upstream responded 503"));
      for (const invite of invites) expect((await call("DELETE", `/api/organizations/${org}/invites/${invite.inviteId}`)).status).toBe(200);
      expect(await pending()).toEqual([
        { kind: "revoke_invitation", target_id: "orginv_1", attempts: 1 },
        { kind: "revoke_invitation", target_id: "orginv_2", attempts: 1 },
      ]);
      upstream.revokeInvitation.mockResolvedValue(undefined);
      // Still inside the 30 s claim lease of the last attempts: nothing is sent twice at once.
      expect(await composition.cleanups!.run()).toEqual({ done: 0, failed: 0 });
      clock = new Date(clock.getTime() + 31_000);
      expect((await call("DELETE", `/api/organizations/${org}/invites/${invites[0]!.inviteId}`)).status).toBe(200);
      expect(await pending()).toEqual([]);
      expect(upstream.revokeInvitation).toHaveBeenLastCalledWith(org, expect.stringMatching(/^orginv_[12]$/));
    });

    it("drops a Clerk invitation revoke that Clerk refuses for good instead of retrying it (#4128)", async () => {
      const { call } = await app();
      const invites = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test", "leo@northwind.test"], role: "org:member" })).json()).invites;
      const queued = () => db.selectFrom("organization_clerk_cleanups").select(["target_id", "state"]).execute();
      // Already accepted, revoked or gone at Clerk: there is nothing left to revoke.
      upstream.revokeInvitation.mockRejectedValueOnce(Object.assign(new Error("Clerk upstream responded 404"), { status: 404 }));
      expect((await call("DELETE", `/api/organizations/${org}/invites/${invites[0]!.inviteId}`)).status).toBe(200);
      expect(await queued()).toEqual([]);
      // Clerk refusing our credentials is not about the invitation, so that one is kept and retried.
      upstream.revokeInvitation.mockRejectedValueOnce(Object.assign(new Error("Clerk upstream responded 401"), { status: 401 }));
      expect((await call("DELETE", `/api/organizations/${org}/invites/${invites[1]!.inviteId}`)).status).toBe(200);
      expect(await queued()).toEqual([{ target_id: "orginv_2", state: "pending" }]);
    });

    it("claims each Clerk cleanup at its own time and never completes one that another worker has claimed since (#4128 r2 P0-3)", async () => {
      const { call, composition } = await app();
      const invites = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test", "leo@northwind.test"], role: "org:member" })).json()).invites;
      upstream.revokeInvitation.mockRejectedValue(new Error("Clerk upstream responded 503"));
      for (const invite of invites) await call("DELETE", `/api/organizations/${org}/invites/${invite.inviteId}`);
      clock = new Date(clock.getTime() + 31_000);
      // The first call takes 40 s; meanwhile its lease runs out and another worker claims the same row.
      upstream.revokeInvitation.mockImplementationOnce(async (_org: string, invitationId: string) => {
        clock = new Date(clock.getTime() + 40_000);
        await db.updateTable("organization_clerk_cleanups").set({ attempts: 9 }).where("target_id", "=", invitationId).execute();
      });
      await composition.cleanups!.run();
      const rows = await db.selectFrom("organization_clerk_cleanups").select(["attempts", "updated_at"]).orderBy("attempts").execute();
      // The second row was claimed when its own call began (40 s in); the first is still the other worker's.
      expect(rows).toEqual([{ attempts: 2, updated_at: clock }, { attempts: 9, updated_at: expect.any(Date) }]);
    });

    it("refuses Undo after the window", async () => {
      const { call } = await app();
      const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" })).json()).invites;
      const revoked = await (await call("DELETE", `/api/organizations/${org}/invites/${invite!.inviteId}`)).json() as { revision: number };
      clock = new Date(clock.getTime() + 11_000);
      expect((await call("POST", `/api/organizations/${org}/invites/${invite!.inviteId}/undo-revoke`, { revision: revoked.revision })).status).toBe(409);
    });

    it("resend expires the old invite and issues a fresh code", async () => {
      const { call } = await app();
      const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" })).json()).invites;
      const fresh = OrganizationInviteSchema.parse(await (await call("POST", `/api/organizations/${org}/invites/${invite!.inviteId}/resend`, {})).json());
      expect(fresh.inviteId).not.toBe(invite!.inviteId);
      const list = OrganizationInviteListSchema.parse(await (await call("GET", `/api/organizations/${org}/invites`)).json());
      expect(list.invites.find((entry) => entry.inviteId === invite!.inviteId)?.status).toBe("expired");
      const codes = upstream.createInvitation.mock.calls.map((callArgs) => (callArgs[0].redirectUrl as string).split("/").pop());
      expect(new Set(codes).size).toBe(2);
    });

    it("the sweeper expires pending invites past their expiry", async () => {
      const { call, composition } = await app();
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      clock = new Date(clock.getTime() + 31 * 24 * 60 * 60_000);
      expect(await composition.invites!.expireDue()).toBe(1);
      expect(await composition.invites!.expireDue()).toBe(0);
    });
  });

  describe("invite links", () => {
    it("returns the link once with a labelled row, and only a hash is stored", async () => {
      const { call } = await app();
      const response = await call("POST", `/api/organizations/${org}/invite-links`, { expiresInDays: 7, maxUses: 5, requireApproval: true });
      expect(response.status).toBe(201);
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const result = CreateInviteLinkResultSchema.parse(await response.json());
      const code = result.url.split("/").pop()!;
      expect(result.invite).toMatchObject({ kind: "link", label: `Link no-${code.slice(0, 4)}`, uses: 0, maxUses: 5, requireApproval: true, status: "pending" });
      expect(Date.parse(result.invite.expiresAt) - clock.getTime()).toBe(7 * 24 * 60 * 60_000);
      const list = OrganizationInviteListSchema.parse(await (await call("GET", `/api/organizations/${org}/invites`)).json());
      expect(JSON.stringify(list)).not.toContain(code);
    });

    it("answers 503 while the team_invite_links kill switch is off, never 404", async () => {
      env = { MATRIX_FLAGS: "all,-team_invite_links" };
      const { call } = await app();
      expect((await call("POST", `/api/organizations/${org}/invite-links`, {})).status).toBe(503);
      expect((await call("GET", `/api/organizations/${org}/invites`)).status).toBe(200);
    });

    it("refuses an expiry other than 1, 7 or 30 days and a use cap above 500", async () => {
      const { call } = await app();
      expect((await call("POST", `/api/organizations/${org}/invite-links`, { expiresInDays: 3 })).status).toBe(422);
      expect((await call("POST", `/api/organizations/${org}/invite-links`, { maxUses: 501 })).status).toBe(422);
    });
  });

  describe("review fixes (#4125)", () => {
    it("returns an existing team with its members on a repeated create", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Ops" })).json());
      await call("PUT", `/api/organizations/${org}/groups/${group.groupId}/members/${member}`);
      const again = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "ops" })).json());
      expect(again).toMatchObject({ groupId: group.groupId, memberCount: 1, memberActorIds: [member] });
    });

    it("refuses an undo that would pass the 500 pending-invite cap", async () => {
      const { call } = await app();
      const link = CreateInviteLinkResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invite-links`, {})).json());
      const revoked = await (await call("DELETE", `/api/organizations/${org}/invites/${link.invite.inviteId}`)).json() as { revision: number };
      await db.insertInto("organization_invites").values(Array.from({ length: 500 }, (_, index) => ({
        invite_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, organization_id: org, kind: "link" as const, email_lower: null,
        code_hash: Buffer.from(index.toString(16).padStart(64, "0"), "hex"), code_preview: "AAAA", role: "org:member" as const,
        max_uses: 1, state: "pending" as const, created_by: admin, expires_at: new Date(clock.getTime() + 86_400_000),
      }))).execute();
      expect((await call("POST", `/api/organizations/${org}/invites/${link.invite.inviteId}/undo-revoke`, { revision: revoked.revision })).status).toBe(409);
      // Every pending invite stays reachable in the list, beyond the closed-history window.
      const list = OrganizationInviteListSchema.parse(await (await call("GET", `/api/organizations/${org}/invites`)).json());
      expect(list.invites.filter((invite) => invite.status === "pending")).toHaveLength(500);
    });

    it("revokes a Clerk invitation that finished sending after its invite was revoked", async () => {
      let release!: () => void;
      upstream.createInvitation.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { invitationId: "orginv_late" }; });
      const { call } = await app();
      const sending = call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      await vi.waitFor(() => expect(upstream.createInvitation).toHaveBeenCalled());
      const [row] = await db.selectFrom("organization_invites").select("invite_id").execute();
      await call("DELETE", `/api/organizations/${org}/invites/${row!.invite_id}`);
      release();
      await sending;
      expect(upstream.revokeInvitation).toHaveBeenCalledWith(org, "orginv_late");
    });
  });

  it("records who did each admin action, and an undo never erases the revoke (#4125 audit)", async () => {
    const { call } = await app();
    const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Ops" })).json());
    await call("PATCH", `/api/organizations/${org}/groups/${group.groupId}`, { name: "Ops team", revision: group.revision });
    const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" })).json()).invites;
    const revoked = await (await call("DELETE", `/api/organizations/${org}/invites/${invite!.inviteId}`)).json() as { revision: number };
    await call("POST", `/api/organizations/${org}/invites/${invite!.inviteId}/undo-revoke`, { revision: revoked.revision });
    const audit = await db.selectFrom("organization_audit").select(["actor_id", "action", "subject_ref"]).orderBy("entry_id").execute();
    expect(audit.map((entry) => entry.action)).toEqual(["team.group.created", "team.group.renamed", "team.invite.created", "team.invite.revoked", "team.invite.restored"]);
    expect(new Set(audit.map((entry) => entry.actor_id))).toEqual(new Set([admin]));
    expect(JSON.stringify(audit)).not.toContain("ava@");
  });

  it("refuses an admin write when Clerk's roles cannot be refreshed, instead of trusting the stored role", async () => {
    const { call } = await app();
    clerkDown = true;
    expect((await call("POST", `/api/organizations/${org}/groups`, { name: "Ops" })).status).toBe(503);
    expect(await db.selectFrom("organization_groups").select("group_id").execute()).toEqual([]);
  });
});
