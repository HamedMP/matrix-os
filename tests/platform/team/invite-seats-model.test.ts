import fc from "fast-check";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { TeamGroups } from "../../../packages/platform/src/team/groups.js";
import { TeamInvites } from "../../../packages/platform/src/team/invites.js";
import { ClerkCleanups } from "../../../packages/platform/src/team/clerk-cleanups.js";
import { TeamJoin, type JoinUpstream } from "../../../packages/platform/src/team/join.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/**
 * Model-based test of the invite-seat protocol (specs/2789-team-org-sharing/models/InviteSeats.tla)
 * against the real services: random interleavings of accept, Clerk outages, retries and admin
 * decisions must keep the TLA+ invariants on the stored rows.
 */
const org = "org_2model0000000000000000001";
const admin = "user_admin00000000000000000";
/** Unique actors per run: the shared database keeps earlier runs' redemptions, which the sweep may retry. */
let run = 0;
/** The fake Clerk's memberships (actor -> created at), kept across runs like the database. */
const clerkMembers = new Map<string, Date>();

type Op =
  | { kind: "accept"; who: number }
  | { kind: "clerk"; up: boolean }
  | { kind: "sweep" }
  | { kind: "decide"; who: number; approve: boolean };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("accept" as const), who: fc.integer({ min: 0, max: 2 }) }),
  fc.record({ kind: fc.constant("clerk" as const), up: fc.boolean() }),
  fc.record({ kind: fc.constant("sweep" as const) }),
  fc.record({ kind: fc.constant("decide" as const), who: fc.integer({ min: 0, max: 2 }), approve: fc.boolean() }),
);

describe("invite seats: model-based test against TeamJoin (quality bar §9)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;

  beforeAll(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    await db.insertInto("organizations").values({
      organization_id: org, name: "Model", slug: "model", ai_submission: "members", lifecycle: "active", source_updated_at: new Date(), verified_at: new Date(),
    }).execute();
  });

  afterAll(async () => {
    await destroyTestPlatformDb(fixture.db);
  });

  it("keeps use_count equal to seats held, within the cap, with members only among joined", async () => {
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 1, max: 2 }), fc.boolean(), fc.array(opArb, { minLength: 1, maxLength: 14 }),
      async (maxUses, requireApproval, ops) => {
        run += 1;
        const people = ["a", "b", "c"].map((letter) => `user_${letter}${String(run).padStart(10, "0")}`);
        const mine = new Set(people);
        let clerkUp = true;
        const upstream: JoinUpstream = {
          createMembership: async (_org, actorId) => {
            if (!clerkUp) throw new Error("Clerk upstream responded 503");
            const created = !clerkMembers.has(actorId);
            if (created) clerkMembers.set(actorId, new Date());
            return { created, membershipId: `orgmem_${actorId}` };
          },
          removeMembership: async () => { throw new Error("Cleanup must not delete an actor-addressed membership"); },
          getMembership: async (_org, actorId) => {
            if (!clerkUp) throw new Error("Clerk upstream responded 503");
            const createdAt = clerkMembers.get(actorId);
            return createdAt ? { membershipId: `orgmem_${actorId}`, createdAt } : null;
          },
          listVerifiedEmails: async () => [],
        };
        const invites = new TeamInvites({ db, groups: new TeamGroups(db), appOrigin: "https://app.matrix-os.com" });
        const join = new TeamJoin({ db, upstream, cleanups: new ClerkCleanups({ db, upstream: { getMembership: upstream.getMembership } }) });
        const waitingRevision = async (inviteId: string, actorId: string) => Number((await db.selectFrom("organization_invite_redemptions").select("revision")
          .where("invite_id", "=", inviteId).where("actor_id", "=", actorId).executeTakeFirst())?.revision ?? 1);
        const { url, invite } = await invites.createLink({ organizationId: org, organizationSlug: "model", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses, requireApproval });
        const code = url.split("/").pop()!;
        for (const op of ops) {
          if (op.kind === "accept") await join.accept(code, people[op.who]!);
          else if (op.kind === "clerk") clerkUp = op.up;
          else if (op.kind === "sweep") await join.retryAwaitingUpstream();
          // The decision carries the revision the admin read, as the join-request queue gives it.
          else await join.decide({ organizationId: org, inviteId: invite.inviteId, actorId: people[op.who]!, revision: await waitingRevision(invite.inviteId, people[op.who]!), decision: op.approve ? "approve" : "deny", decidedBy: admin })
            .catch((error: unknown) => {
              // Deciding someone who is not waiting is a conflict, never a state change.
              if (!(error instanceof Error) || error.message !== "conflict") throw error;
            });
        }
        const row = await db.selectFrom("organization_invites").select(["use_count", "max_uses", "state"]).where("invite_id", "=", invite.inviteId).executeTakeFirstOrThrow();
        const redemptions = await db.selectFrom("organization_invite_redemptions").select(["actor_id", "state"]).where("invite_id", "=", invite.inviteId).execute();
        const holding = redemptions.filter((entry) => ["awaiting_approval", "awaiting_upstream", "joined"].includes(entry.state));
        // SeatsMatch and NeverOverCap
        expect(row.use_count).toBe(holding.length);
        expect(holding.length).toBeLessThanOrEqual(row.max_uses);
        // ExhaustedMeansFull
        if (row.state === "exhausted") expect(row.use_count).toBe(row.max_uses);
        // NoStrayMembership: with no call open and no removal owed, a membership this run made belongs to a joined person.
        for (const actorId of mine) {
          if (clerkMembers.has(actorId)) expect(redemptions.find((entry) => entry.actor_id === actorId)?.state).toBe("joined");
        }
        // JoinedAreMembers
        for (const entry of redemptions) {
          if (entry.state === "joined") expect(clerkMembers.has(entry.actor_id)).toBe(true);
        }
        expect(await db.selectFrom("organization_clerk_cleanups").select("kind").where("organization_id", "=", org).execute()).toEqual([]);
      },
    ), { numRuns: 40 });
  }, 120_000);
});
