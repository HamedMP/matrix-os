/**
 * Organization projection repository (S03 / T016, T017). All multi-row
 * changes run inside one transaction that locks the organization row, so
 * the membership epoch is monotonic under concurrent webhooks and
 * reconciliations. Clerk timestamps decide staleness; local receipt time
 * never does.
 */
import { randomUUID } from "node:crypto";
import { TEAM_MAX_MEMBERS } from "@matrix-os/contracts";
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  CollaborationDenialState,
  OrganizationInboxOutcome,
  OrganizationMembershipState,
  OrganizationPlatformDatabase,
} from "./database.js";
import type { MemberProfile, MembershipSnapshot, OrganizationSnapshot } from "./roles.js";

type Executor = Kysely<OrganizationPlatformDatabase> | Transaction<OrganizationPlatformDatabase>;

export interface OrganizationRecord {
  organizationId: string;
  name: string;
  slug: string;
  aiSubmission: "members" | "owner_only";
  lifecycle: "active" | "deleted";
  membershipEpoch: number;
  sourceUpdatedAt: Date;
  verifiedAt: Date | null;
}

export interface MembershipRecord {
  organizationId: string;
  actorId: string;
  membershipId: string;
  role: string;
  state: OrganizationMembershipState;
  clerkCreatedAt: Date | null;
  membershipEpoch: number;
  sourceUpdatedAt: Date;
  displayName: string | null;
  email: string | null;
  imageUrl: string | null;
  /** When the source observed each stored profile field (internal ordering, never returned to clients). */
  profileObservedAt: { displayName: Date | null; email: Date | null; imageUrl: Date | null };
}

export interface EndedMembership {
  organizationId: string;
  actorId: string;
}

type MembershipAbsenceCandidate = Pick<MembershipRecord, "actorId" | "membershipId" | "membershipEpoch" | "sourceUpdatedAt">;

export type MembershipApplyOutcome = "applied" | "stale" | "unchanged";

export interface DenialRecord {
  denialId: string;
  organizationId?: string;
  actorId?: string;
  scopeId?: string;
  generation: number;
  fencedAt: string;
  ackDeadline: string;
  state: CollaborationDenialState;
  acknowledgedAt?: string;
}

export interface DenialRuntimeRecord {
  runtimeId: string;
  attempts: number;
  deadLetter: boolean;
  acknowledgedAt: string | null;
}

export const ORGANIZATION_LIST_LIMIT = 100;
export const MEMBERSHIP_PAGE_LIMIT = 100;
const MAX_DENIAL_RUNTIMES = 256;

function asDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

function asIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function asNumber(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

/**
 * Runs inside the transaction that removes or replaces a membership, whichever path ended it:
 * the Clerk webhook, a reconciliation, or the organization's deletion. It gets that transaction and
 * must not call out. If it throws, the membership change rolls back with it.
 */
export type MembershipEndedHook = (executor: Executor, ended: EndedMembership & { membershipId: string }) => Promise<void>;
type MembershipHooks = { membershipEnded?: MembershipEndedHook };

export class PlatformOrganizationRepository {
  private readonly now: () => Date;
  /** Shared with every transaction-scoped copy, so a hook set later still runs in their transactions. */
  private readonly hooks: MembershipHooks;

  constructor(private readonly db: Executor, options: { now?: () => Date; hooks?: MembershipHooks } = {}) {
    this.now = options.now ?? (() => new Date());
    this.hooks = options.hooks ?? {};
  }

  /** The connection or transaction this repository writes through (for a `MembershipProjectionHook`). */
  get executor(): Executor {
    return this.db;
  }

  /** Registers what else ends with a membership (WS-11: the person's team places, spec 2789 R-18). */
  setMembershipEndedHook(hook: MembershipEndedHook): void {
    this.hooks.membershipEnded = hook;
  }

  async transaction<T>(fn: (repository: PlatformOrganizationRepository) => Promise<T>): Promise<T> {
    if (this.db.isTransaction) return fn(this);
    return (this.db as Kysely<OrganizationPlatformDatabase>).transaction().execute(async (trx) => fn(new PlatformOrganizationRepository(trx, { now: this.now, hooks: this.hooks })));
  }

  /**
   * Runs several reads against one snapshot (a read-only REPEATABLE READ transaction), so an epoch
   * and the rows it describes are read as one committed state even while memberships change.
   * Reads only: no writes and no outside calls inside `fn`.
   */
  async readSnapshot<T>(fn: (repository: PlatformOrganizationRepository) => Promise<T>): Promise<T> {
    if (this.db.isTransaction) return fn(this);
    return (this.db as Kysely<OrganizationPlatformDatabase>).transaction().setIsolationLevel("repeatable read").setAccessMode("read only")
      .execute(async (trx) => fn(new PlatformOrganizationRepository(trx, { now: this.now, hooks: this.hooks })));
  }

  async getOrganization(organizationId: string): Promise<OrganizationRecord | null> {
    const row = await this.db.selectFrom("organizations").selectAll().where("organization_id", "=", organizationId).executeTakeFirst();
    return row ? toOrganization(row) : null;
  }

  /**
   * Reads an organization's verification and one actor's membership in a single
   * statement, so both come from the same snapshot even while a reconciliation
   * is committing. Returns null when the organization is unknown.
   */
  async getMembershipSnapshot(input: { organizationId: string; actorId: string }): Promise<{
    lifecycle: OrganizationRecord["lifecycle"];
    verifiedAt: Date | null;
    membershipState: MembershipRecord["state"] | null;
  } | null> {
    const row = await this.db
      .selectFrom("organizations as o")
      .leftJoin("organization_memberships as m", (join) => join
        .onRef("m.organization_id", "=", "o.organization_id")
        .on("m.actor_id", "=", input.actorId))
      .select(["o.lifecycle", "o.verified_at", "m.state"])
      .where("o.organization_id", "=", input.organizationId)
      .executeTakeFirst();
    if (!row) return null;
    return { lifecycle: row.lifecycle, verifiedAt: asDate(row.verified_at), membershipState: row.state };
  }

  async getMembership(input: { organizationId: string; actorId: string }): Promise<MembershipRecord | null> {
    const row = await this.db.selectFrom("organization_memberships").selectAll()
      .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).executeTakeFirst();
    return row ? toMembership(row) : null;
  }

  /** Upserts the organization; name/slug/policy/lifecycle only move forward in Clerk time. */
  async applyOrganization(snapshot: OrganizationSnapshot): Promise<OrganizationRecord> {
    const now = this.now();
    await this.db.insertInto("organizations").values({
      organization_id: snapshot.organizationId,
      name: snapshot.name,
      slug: snapshot.slug,
      ai_submission: snapshot.aiSubmission,
      lifecycle: snapshot.lifecycle ?? "active",
      source_updated_at: snapshot.sourceUpdatedAt,
      updated_at: now,
    }).onConflict((oc) => oc.column("organization_id").doUpdateSet({
      name: snapshot.name,
      slug: snapshot.slug,
      ai_submission: snapshot.aiSubmission,
      lifecycle: snapshot.lifecycle ?? "active",
      source_updated_at: snapshot.sourceUpdatedAt,
      updated_at: now,
    }).where("organizations.source_updated_at", "<=", snapshot.sourceUpdatedAt)).execute();
    const record = await this.getOrganization(snapshot.organizationId);
    if (!record) throw new Error("Organization upsert did not persist");
    return record;
  }

  /**
   * Applies one membership state from Clerk. Runs in its own transaction
   * (or the caller's), locks the organization row, refuses events older than
   * the stored source time, and bumps the organization epoch on every
   * applied change.
   */
  async applyMembership(input: MembershipSnapshot & { organizationId: string; state: OrganizationMembershipState }): Promise<{
    outcome: MembershipApplyOutcome;
    membershipEpoch: number;
    ended: boolean;
  }> {
    return this.transaction(async (repo) => {
      const org = await repo.lockOrganization(input.organizationId);
      const existing = await repo.getMembership({ organizationId: input.organizationId, actorId: input.actorId });
      const same = existing?.membershipId === input.membershipId;
      const at = input.sourceUpdatedAt.getTime();
      const stale = { outcome: "stale" as const, membershipEpoch: existing?.membershipEpoch ?? org.membershipEpoch, ended: false };
      const clock = await repo.db.insertInto("organization_membership_clock").values({
        membership_id: input.membershipId, source_updated_at: input.sourceUpdatedAt, state: input.state,
      }).onConflict((conflict) => conflict.column("membership_id").doUpdateSet({
        source_updated_at: input.sourceUpdatedAt, state: input.state,
      }).where((eb) => eb.and([
        eb("organization_membership_clock.source_updated_at", "<=", input.sourceUpdatedAt),
        eb.or([eb("organization_membership_clock.state", "=", "active"), eb.val(input.state === "removed")]),
      ]))).returning("membership_id").executeTakeFirst();
      if (!clock || (same && existing!.sourceUpdatedAt.getTime() > at)) return stale;
      if (same && existing!.sourceUpdatedAt.getTime() === at && input.state === "active"
        && (existing!.role !== input.role || existing!.state === "removed")) return stale;
      if (existing && !same && (input.state === "removed" || (
        (input.createdAt?.getTime() ?? at) <= (existing.clerkCreatedAt ?? existing.sourceUpdatedAt).getTime()
      ))) return stale;
      const clerkCreatedAt = input.createdAt ?? (same ? existing?.clerkCreatedAt : null) ?? null;
      if (same && existing!.state === input.state && existing!.role === input.role) {
        // A renamed person keeps the same membership: refresh the display profile only, never the
        // epoch, which would end every activation the member holds.
        // Written even when the values match, so the observation time advances and a report
        // observed in between cannot later pass for the newest.
        const profile = newerProfile(existing, input.profile);
        if (profile || existing!.sourceUpdatedAt.getTime() < at || (!existing!.clerkCreatedAt && clerkCreatedAt)) {
          await repo.db.updateTable("organization_memberships").set({
            ...profileColumns(profile), source_updated_at: input.sourceUpdatedAt, clerk_created_at: clerkCreatedAt,
          })
            .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).execute();
        }
        return { outcome: "unchanged", membershipEpoch: existing!.membershipEpoch, ended: false };
      }
      const epoch = await repo.bumpEpoch(input.organizationId, org.membershipEpoch);
      const now = repo.now();
      const profile = newerProfile(existing, input.profile);
      await repo.db.insertInto("organization_memberships").values({
        organization_id: input.organizationId,
        actor_id: input.actorId,
        membership_id: input.membershipId,
        clerk_created_at: clerkCreatedAt,
        role: input.role,
        state: input.state,
        membership_epoch: epoch,
        source_updated_at: input.sourceUpdatedAt,
        updated_at: now,
        ...profileColumns(profile),
      }).onConflict((oc) => oc.columns(["organization_id", "actor_id"]).doUpdateSet({
        membership_id: input.membershipId,
        clerk_created_at: clerkCreatedAt,
        role: input.role,
        state: input.state,
        membership_epoch: epoch,
        source_updated_at: input.sourceUpdatedAt,
        updated_at: now,
        // A change that reports no profile, or an older one, keeps the stored profile.
        ...profileColumns(profile),
      })).execute();
      const ended = existing?.state === "active" && (input.state === "removed" || !same);
      if (ended) {
        await repo.queueMembershipRevocation(input, epoch, now);
      }
      if (existing && existing.state !== "removed" && (ended || existing.membershipId !== input.membershipId)) {
        await repo.hooks.membershipEnded?.(repo.db, {
          organizationId: input.organizationId, actorId: input.actorId, membershipId: existing.membershipId,
        });
      }
      return { outcome: "applied", membershipEpoch: epoch, ended };
    });
  }

  private async queueMembershipRevocation(input: EndedMembership, epoch: number, now: Date): Promise<void> {
    await this.db.insertInto("organization_revocation_outbox").values({
      intent_id: randomUUID(), organization_id: input.organizationId, actor_id: input.actorId,
      membership_epoch: epoch, created_at: now, denial_id: null, next_attempt_at: now,
      claimed_by: null, claimed_until: null,
    }).execute();
  }

  /** Versions of active memberships skipped by a roster read. Check these with Clerk before removing them. */
  async listUnlistedMemberships(organizationId: string, listedActors: readonly string[]): Promise<MembershipAbsenceCandidate[]> {
    let query = this.db.selectFrom("organization_memberships")
      .select(["actor_id", "membership_id", "membership_epoch", "source_updated_at"])
      .where("organization_id", "=", organizationId).where("state", "=", "active");
    if (listedActors.length > 0) query = query.where("actor_id", "not in", listedActors);
    const rows = await query.orderBy("actor_id").limit(TEAM_MAX_MEMBERS + 1).execute();
    if (rows.length > TEAM_MAX_MEMBERS) throw new Error("Organization exceeds the supported member count");
    return rows.map((row) => ({
      actorId: row.actor_id, membershipId: row.membership_id, membershipEpoch: asNumber(row.membership_epoch),
      sourceUpdatedAt: asDate(row.source_updated_at)!,
    }));
  }

  /** Applies a consistent roster or a paginated roster whose omissions were confirmed separately. */
  async reconcileOrganization(
    snapshot: { organization: OrganizationSnapshot; members: readonly MembershipSnapshot[] },
    verifiedAt: Date,
    confirmedAbsent?: readonly MembershipAbsenceCandidate[],
    absenceCheckedAt: Date = verifiedAt,
  ): Promise<{
    verified: boolean;
    endedMemberships: EndedMembership[];
    membershipEpoch: number;
  }> {
    return this.transaction(async (repo) => {
      await repo.applyOrganization(snapshot.organization);
      const org = await repo.lockOrganization(snapshot.organization.organizationId);
      if (org.verifiedAt && org.verifiedAt > verifiedAt) {
        return { verified: true, endedMemberships: [], membershipEpoch: org.membershipEpoch };
      }
      const listed = new Set(snapshot.members.map((member) => member.actorId));
      const unlisted = await repo.listUnlistedMemberships(org.organizationId, [...listed]);
      if (confirmedAbsent) {
        const checked = new Map(confirmedAbsent.map((candidate) => [candidate.actorId, candidate]));
        if (unlisted.some((candidate) => {
          const previous = checked.get(candidate.actorId);
          return previous?.membershipId !== candidate.membershipId
            || previous.membershipEpoch !== candidate.membershipEpoch
            || previous.sourceUpdatedAt.getTime() !== candidate.sourceUpdatedAt.getTime();
        })) {
          // A webhook changed a candidate while the Clerk query was in flight. Its answer cannot
          // remove the replacement or extend verification for a roster that omitted it.
          return { verified: false, endedMemberships: [], membershipEpoch: org.membershipEpoch };
        }
      }
      const ended: EndedMembership[] = [];
      let verified = true;
      for (const member of snapshot.members) {
        await repo.applyMembership({ ...member, organizationId: org.organizationId, state: "active" });
      }
      for (const candidate of unlisted) {
        const result = await repo.applyMembership({
          organizationId: org.organizationId,
          actorId: candidate.actorId,
          membershipId: candidate.membershipId,
          role: "org:member",
          sourceUpdatedAt: absenceCheckedAt,
          state: "removed",
        });
        if (result.ended) ended.push({ organizationId: org.organizationId, actorId: candidate.actorId });
        else verified = false;
      }
      await repo.db.updateTable("organizations").set({ verified_at: verified ? verifiedAt : null, updated_at: repo.now() })
        .where("organization_id", "=", org.organizationId).execute();
      const current = await repo.getOrganization(org.organizationId);
      return { verified, endedMemberships: ended, membershipEpoch: current?.membershipEpoch ?? org.membershipEpoch };
    });
  }

  async tombstoneAllMemberships(organizationId: string, sourceUpdatedAt: Date): Promise<EndedMembership[]> {
    return this.transaction(async (repo) => {
      await repo.lockOrganization(organizationId);
      const active = await repo.db.selectFrom("organization_memberships").select(["actor_id", "membership_id"])
        .where("organization_id", "=", organizationId).where("state", "=", "active").limit(MAX_DENIAL_RUNTIMES * 4).execute();
      const ended: EndedMembership[] = [];
      for (const row of active) {
        const result = await repo.applyMembership({
          organizationId, actorId: row.actor_id, membershipId: row.membership_id, role: "org:member", sourceUpdatedAt, state: "removed",
        });
        if (result.ended) ended.push({ organizationId, actorId: row.actor_id });
      }
      return ended;
    });
  }

  async recordInboxEvent(input: { eventId: string; eventType: string; payloadHash: string }): Promise<"new" | "duplicate" | "conflict"> {
    const inserted = await this.db.insertInto("organization_webhook_inbox").values({
      event_id: input.eventId,
      event_type: input.eventType,
      payload_hash: input.payloadHash,
      received_at: this.now(),
    }).onConflict((oc) => oc.column("event_id").doNothing()).returning("event_id").executeTakeFirst();
    if (inserted) return "new";
    const existing = await this.db.selectFrom("organization_webhook_inbox").select("payload_hash")
      .where("event_id", "=", input.eventId).executeTakeFirst();
    return existing?.payload_hash === input.payloadHash ? "duplicate" : "conflict";
  }

  async markInboxOutcome(eventId: string, outcome: OrganizationInboxOutcome): Promise<void> {
    await this.db.updateTable("organization_webhook_inbox").set({ outcome, processed_at: this.now() })
      .where("event_id", "=", eventId).execute();
  }

  async pruneInbox(before: Date): Promise<number> {
    const result = await this.db.deleteFrom("organization_webhook_inbox").where("received_at", "<", before).executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }

  async listOrganizationsForActorPage(actorId: string, limit = ORGANIZATION_LIST_LIMIT): Promise<{
    organizations: Array<{ organization: OrganizationRecord; membership: MembershipRecord }>;
    complete: boolean;
  }> {
    const boundedLimit = Math.min(Math.max(limit, 1), ORGANIZATION_LIST_LIMIT);
    const rows = await this.db.selectFrom("organization_memberships as m")
      .innerJoin("organizations as o", "o.organization_id", "m.organization_id")
      .selectAll("m")
      .select(["o.name", "o.slug", "o.ai_submission", "o.lifecycle", "o.source_updated_at as org_source_updated_at", "o.verified_at", "o.membership_epoch as org_epoch"])
      .where("m.actor_id", "=", actorId).where("m.state", "=", "active").where("o.lifecycle", "=", "active")
      .orderBy("m.organization_id").limit(boundedLimit + 1).execute();
    const organizations = rows.slice(0, boundedLimit).map((row) => ({
      organization: {
        organizationId: row.organization_id,
        name: row.name,
        slug: row.slug,
        aiSubmission: row.ai_submission,
        lifecycle: row.lifecycle,
        membershipEpoch: asNumber(row.org_epoch),
        sourceUpdatedAt: asDate(row.org_source_updated_at)!,
        verifiedAt: asDate(row.verified_at),
      },
      membership: toMembership(row),
    }));
    return { organizations, complete: rows.length <= boundedLimit };
  }

  async listOrganizationsForActor(actorId: string, limit = ORGANIZATION_LIST_LIMIT): Promise<Array<{ organization: OrganizationRecord; membership: MembershipRecord }>> {
    return (await this.listOrganizationsForActorPage(actorId, limit)).organizations;
  }

  async listMembers(organizationId: string, page: { limit: number; afterActorId?: string }): Promise<{ members: MembershipRecord[]; nextActorId?: string }> {
    const limit = Math.min(Math.max(page.limit, 1), MEMBERSHIP_PAGE_LIMIT);
    let query = this.db.selectFrom("organization_memberships").selectAll()
      .where("organization_id", "=", organizationId).where("state", "=", "active").orderBy("actor_id").limit(limit + 1);
    if (page.afterActorId) query = query.where("actor_id", ">", page.afterActorId);
    const rows = await query.execute();
    const members = rows.slice(0, limit).map(toMembership);
    return rows.length > limit ? { members, nextActorId: members[members.length - 1]!.actorId } : { members };
  }

  async listMemberCounts(organizationIds: readonly string[]): Promise<Map<string, number>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.db.selectFrom("organization_memberships")
      .select("organization_id")
      .select((eb) => eb.fn.count<number>("actor_id").as("member_count"))
      .where("organization_id", "in", [...organizationIds])
      .where("state", "=", "active")

      .groupBy("organization_id")
      .execute();
    return new Map(rows.map((row) => [row.organization_id, asNumber(row.member_count)]));
  }

  // --- revocation intents (durable outbox drained by the control authority) --------------------

  /**
   * Claims due revocation intents for one drainer: `FOR UPDATE SKIP LOCKED`
   * so concurrent drainers never take the same intent, a claim lease so a
   * crashed drainer's intents become claimable again, and the attempt
   * counter, next-attempt backoff and dead-letter flag updated in the same
   * statement so a crash after the claim still counts as an attempt.
   */
  async claimDueRevocationIntents(input: { now: Date; drainerId: string; leaseMs: number; limit?: number; maxAttempts: number }): Promise<Array<{
    intentId: string; organizationId: string; actorId: string; membershipEpoch: number; attempts: number; deadLetter: boolean;
  }>> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
    const claimedUntil = new Date(input.now.getTime() + input.leaseMs);
    const rows = await sql<{
      intent_id: string; organization_id: string; actor_id: string; membership_epoch: number | string; attempts: number; dead_letter: boolean;
    }>`
      UPDATE organization_revocation_outbox AS o
      SET attempts = o.attempts + 1,
          dead_letter = (o.attempts + 1 >= ${input.maxAttempts}),
          next_attempt_at = ${input.now}::timestamptz + make_interval(secs => LEAST(60, power(2, LEAST(o.attempts + 1, 10)))),
          claimed_by = ${input.drainerId},
          claimed_until = ${claimedUntil}
      WHERE o.intent_id IN (
        SELECT intent_id FROM organization_revocation_outbox
        WHERE denial_id IS NULL AND dead_letter = false AND next_attempt_at <= ${input.now}
          AND (claimed_until IS NULL OR claimed_until <= ${input.now})
        ORDER BY created_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING o.intent_id, o.organization_id, o.actor_id, o.membership_epoch, o.attempts, o.dead_letter
    `.execute(this.db);
    return rows.rows.map((row) => ({
      intentId: row.intent_id, organizationId: row.organization_id, actorId: row.actor_id,
      membershipEpoch: asNumber(row.membership_epoch), attempts: row.attempts, deadLetter: row.dead_letter,
    }));
  }

  /** Completes a claimed intent with its denial; only the claiming drainer may complete it, and only once. */
  async completeRevocationIntent(input: { intentId: string; denialId: string; drainerId: string }): Promise<boolean> {
    const updated = await this.db.updateTable("organization_revocation_outbox").set({ denial_id: input.denialId, claimed_until: null })
      .where("intent_id", "=", input.intentId).where("denial_id", "is", null).where("claimed_by", "=", input.drainerId)
      .returning("intent_id").executeTakeFirst();
    return Boolean(updated);
  }

  /** Releases a claim after a failed attempt so the backoff, not the lease, decides the retry. */
  async releaseRevocationIntent(input: { intentId: string; drainerId: string }): Promise<void> {
    await this.db.updateTable("organization_revocation_outbox").set({ claimed_until: null })
      .where("intent_id", "=", input.intentId).where("claimed_by", "=", input.drainerId).where("denial_id", "is", null).execute();
  }

  async describeRevocationIntents(input: { organizationId: string; actorId: string }): Promise<Array<{ intentId: string; denialId: string | null; attempts: number; deadLetter: boolean; claimedBy: string | null }>> {
    const rows = await this.db.selectFrom("organization_revocation_outbox").selectAll()
      .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).orderBy("created_at").execute();
    return rows.map((row) => ({ intentId: row.intent_id, denialId: row.denial_id, attempts: row.attempts, deadLetter: row.dead_letter, claimedBy: row.claimed_by }));
  }

  // --- control authority: denials, fences, acknowledgements -------------------------------------

  /**
   * Creates a denial. With `denialId` supplied (the revocation intent id) the
   * insert is idempotent: a retry after a crash between fence and intent
   * completion finds the existing denial instead of creating a second one.
   */
  async createDenial(input: {
    denialId?: string; organizationId?: string; actorId?: string; scopeId?: string; generation: number; fencedAt: Date; ackDeadline: Date; runtimeIds: readonly string[];
  }): Promise<DenialRecord> {
    if (input.runtimeIds.length > MAX_DENIAL_RUNTIMES) throw new Error("Too many affected runtimes for one denial");
    return this.transaction(async (repo) => {
      const denialId = input.denialId ?? randomUUID();
      if (input.denialId) {
        const existing = await repo.getDenial(denialId);
        if (existing) return existing;
      }
      await repo.db.insertInto("collaboration_denials").values({
        denial_id: denialId,
        organization_id: input.organizationId ?? null,
        actor_id: input.actorId ?? null,
        scope_id: input.scopeId ?? null,
        generation: input.generation,
        fenced_at: input.fencedAt,
        ack_deadline: input.ackDeadline,
        state: "pending",
        acknowledged_at: null,
        created_at: repo.now(),
      }).onConflict((oc) => oc.column("denial_id").doNothing()).execute();
      for (const runtimeId of new Set(input.runtimeIds)) {
        await repo.db.insertInto("collaboration_denial_runtimes").values({
          denial_id: denialId, runtime_id: runtimeId, acknowledged_at: null, next_attempt_at: input.fencedAt,
        }).onConflict((oc) => oc.columns(["denial_id", "runtime_id"]).doNothing()).execute();
      }
      if (input.runtimeIds.length === 0) {
        await repo.db.updateTable("collaboration_denials").set({ state: "completed", acknowledged_at: input.fencedAt })
          .where("denial_id", "=", denialId).execute();
      }
      const record = await repo.getDenial(denialId);
      if (!record) throw new Error("Denial insert did not persist");
      return record;
    });
  }

  async getDenial(denialId: string): Promise<DenialRecord | null> {
    const row = await this.db.selectFrom("collaboration_denials").selectAll().where("denial_id", "=", denialId).executeTakeFirst();
    return row ? toDenial(row) : null;
  }

  async listPendingDenials(limit = 100): Promise<DenialRecord[]> {
    const rows = await this.db.selectFrom("collaboration_denials").selectAll().where("state", "=", "pending")
      .orderBy("fenced_at").limit(Math.min(Math.max(limit, 1), 1_000)).execute();
    return rows.map(toDenial);
  }

  async listDenialRuntimes(denialId: string): Promise<DenialRuntimeRecord[]> {
    const rows = await this.db.selectFrom("collaboration_denial_runtimes").selectAll().where("denial_id", "=", denialId).orderBy("runtime_id").execute();
    return rows.map((row) => ({
      runtimeId: row.runtime_id,
      attempts: row.attempts,
      deadLetter: row.dead_letter,
      acknowledgedAt: row.acknowledged_at ? asIso(row.acknowledged_at) : null,
    }));
  }

  /**
   * A runtime acknowledging generation G with a fence at time T completes its
   * part of every pending denial fenced at or before T whose generation is at
   * most G; a stale generation cannot acknowledge a newer denial.
   */
  async acknowledgeRuntime(input: { runtimeId: string; fenceAt: Date; generation: number; acknowledgedAt: Date }): Promise<string[]> {
    return this.transaction(async (repo) => {
      const pending = await repo.db.selectFrom("collaboration_denial_runtimes as r")
        .innerJoin("collaboration_denials as d", "d.denial_id", "r.denial_id")
        .select(["r.denial_id"])
        .where("r.runtime_id", "=", input.runtimeId).where("r.acknowledged_at", "is", null)
        .where("d.state", "=", "pending").where("d.fenced_at", "<=", input.fenceAt)
        .where("d.generation", "<=", input.generation)
        .forUpdate().execute();
      const completed: string[] = [];
      for (const { denial_id } of pending) {
        await repo.db.updateTable("collaboration_denial_runtimes").set({ acknowledged_at: input.acknowledgedAt })
          .where("denial_id", "=", denial_id).where("runtime_id", "=", input.runtimeId).execute();
        const remaining = await repo.db.selectFrom("collaboration_denial_runtimes").select(sql<number>`count(*)`.as("count"))
          .where("denial_id", "=", denial_id).where("acknowledged_at", "is", null).executeTakeFirst();
        if (Number(remaining?.count ?? 0) === 0) {
          const updated = await repo.db.updateTable("collaboration_denials").set({ state: "completed", acknowledged_at: input.acknowledgedAt })
            .where("denial_id", "=", denial_id).where("state", "=", "pending").returning("denial_id").executeTakeFirst();
          if (updated) completed.push(denial_id);
        }
      }
      return completed;
    });
  }

  /** Lease expiry: a denial whose acknowledgement deadline passed is complete because every lease issued before the fence has lapsed. */
  async completeExpiredDenials(now: Date): Promise<number> {
    const rows = await this.db.updateTable("collaboration_denials")
      .set({ state: "completed", acknowledged_at: sql`ack_deadline` })
      .where("state", "=", "pending").where("ack_deadline", "<=", now).returning("denial_id").execute();
    return rows.length;
  }

  async listDueDeliveries(now: Date, limit = 100, runtimeIds?: readonly string[]): Promise<Array<{ denial: DenialRecord; runtimeId: string; attempts: number }>> {
    if (runtimeIds?.length === 0) return [];
    const rows = await this.db.selectFrom("collaboration_denial_runtimes as r")
      .innerJoin("collaboration_denials as d", "d.denial_id", "r.denial_id")
      .select(["r.runtime_id", "r.attempts"]).selectAll("d")
      .where("r.acknowledged_at", "is", null).where("r.dead_letter", "=", false).where("r.next_attempt_at", "<=", now)
      .$if(runtimeIds !== undefined, (qb) => qb.where("r.runtime_id", "in", runtimeIds!))
      .where("d.state", "=", "pending").orderBy("r.next_attempt_at").limit(Math.min(Math.max(limit, 1), 1_000)).execute();
    return rows.map((row) => ({ denial: toDenial(row), runtimeId: row.runtime_id, attempts: row.attempts }));
  }

  async recordDeliveryAttempt(input: { denialId: string; runtimeId: string; nextAttemptAt: Date; deadLetter: boolean }): Promise<void> {
    await this.db.updateTable("collaboration_denial_runtimes")
      .set({ attempts: sql`attempts + 1`, next_attempt_at: input.nextAttemptAt, dead_letter: input.deadLetter })
      .where("denial_id", "=", input.denialId).where("runtime_id", "=", input.runtimeId).execute();
  }

  private async lockOrganization(organizationId: string): Promise<OrganizationRecord> {
    const row = await this.db.selectFrom("organizations").selectAll().where("organization_id", "=", organizationId).forUpdate().executeTakeFirst();
    if (!row) throw new Error("Organization is not projected");
    return toOrganization(row);
  }

  private async bumpEpoch(organizationId: string, current: number): Promise<number> {
    const row = await this.db.updateTable("organizations")
      .set({ membership_epoch: sql`membership_epoch + 1`, updated_at: this.now() })
      .where("organization_id", "=", organizationId).where("membership_epoch", "=", current)
      .returning("membership_epoch").executeTakeFirst();
    if (!row) throw new Error("Organization epoch moved during the transaction");
    return asNumber(row.membership_epoch);
  }
}

function toOrganization(row: {
  organization_id: string; name: string; slug: string; ai_submission: "members" | "owner_only"; lifecycle: "active" | "deleted";
  membership_epoch: number | string; source_updated_at: Date | string; verified_at: Date | string | null;
}): OrganizationRecord {
  return {
    organizationId: row.organization_id,
    name: row.name,
    slug: row.slug,
    aiSubmission: row.ai_submission,
    lifecycle: row.lifecycle,
    membershipEpoch: asNumber(row.membership_epoch),
    sourceUpdatedAt: asDate(row.source_updated_at)!,
    verifiedAt: asDate(row.verified_at),
  };
}

function toMembership(row: {
  organization_id: string; actor_id: string; membership_id: string; role: string; state: OrganizationMembershipState; clerk_created_at?: Date | string | null;
  membership_epoch: number | string; source_updated_at: Date | string;
  display_name?: string | null; email?: string | null; image_url?: string | null;
  display_name_observed_at?: Date | string | null; email_observed_at?: Date | string | null; image_url_observed_at?: Date | string | null;
}): MembershipRecord {
  return {
    organizationId: row.organization_id,
    actorId: row.actor_id,
    membershipId: row.membership_id,
    role: row.role,
    state: row.state,
    clerkCreatedAt: asDate(row.clerk_created_at),
    membershipEpoch: asNumber(row.membership_epoch),
    sourceUpdatedAt: asDate(row.source_updated_at)!,
    displayName: row.display_name ?? null,
    email: row.email ?? null,
    imageUrl: row.image_url ?? null,
    profileObservedAt: {
      displayName: asDate(row.display_name_observed_at),
      email: asDate(row.email_observed_at),
      imageUrl: asDate(row.image_url_observed_at),
    },
  };
}

/**
 * The reported fields the stored profile has not seen a later observation of (webhooks and
 * reconciles race, and a report may carry only some fields), or nothing when none remain.
 */
function newerProfile(existing: MembershipRecord | null, profile: MemberProfile | undefined): MemberProfile | undefined {
  if (!profile) return undefined;
  const fresh = (stored: Date | null | undefined) => !stored || stored.getTime() <= profile.observedAt.getTime();
  const kept: MemberProfile = { observedAt: profile.observedAt };
  if (profile.displayName !== undefined && fresh(existing?.profileObservedAt.displayName)) kept.displayName = profile.displayName;
  if (profile.email !== undefined && fresh(existing?.profileObservedAt.email)) kept.email = profile.email;
  if (profile.imageUrl !== undefined && fresh(existing?.profileObservedAt.imageUrl)) kept.imageUrl = profile.imageUrl;
  return Object.keys(kept).length > 1 ? kept : undefined;
}

/** Only the fields the source reported, each with its own observation time. */
function profileColumns(profile: MemberProfile | undefined) {
  if (!profile) return {};
  return {
    ...(profile.displayName !== undefined ? { display_name: profile.displayName, display_name_observed_at: profile.observedAt } : {}),
    ...(profile.email !== undefined ? { email: profile.email, email_observed_at: profile.observedAt } : {}),
    ...(profile.imageUrl !== undefined ? { image_url: profile.imageUrl, image_url_observed_at: profile.observedAt } : {}),
  };
}


function toDenial(row: {
  denial_id: string; organization_id: string | null; actor_id: string | null; scope_id: string | null; generation: number | string;
  fenced_at: Date | string; ack_deadline: Date | string; state: CollaborationDenialState; acknowledged_at: Date | string | null;
}): DenialRecord {
  return {
    denialId: row.denial_id,
    ...(row.organization_id ? { organizationId: row.organization_id } : {}),
    ...(row.actor_id ? { actorId: row.actor_id } : {}),
    ...(row.scope_id ? { scopeId: row.scope_id } : {}),
    generation: asNumber(row.generation),
    fencedAt: asIso(row.fenced_at),
    ackDeadline: asIso(row.ack_deadline),
    state: row.state,
    ...(row.acknowledged_at ? { acknowledgedAt: asIso(row.acknowledged_at) } : {}),
  };
}
