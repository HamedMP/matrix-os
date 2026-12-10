import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import {
  MIN_AGGREGATE_GROUP, findTrack, type AssignmentCreateRequest, type AssignmentSummary, type TeamOverview,
} from '@matrix-os/contracts/academy';
import type { PlatformDatabase } from '../db.js';
import { registerPlatformOperationHandler, type PlatformOperationOwner } from '../public-api/operation-handlers.js';
import type { TeamOrgDatabase } from '../team/database.js';

/**
 * Academy for teams on the platform (spec 2796 §9): org admins see aggregates and assign tracks to groups or
 * people. Groups under 5 people carry no numbers; per-person rows exist only for assigned tracks.
 */
export type AcademyOrgDatabase = PlatformDatabase & TeamOrgDatabase;

export const MAX_ASSIGNED_PEOPLE = 1_000;
const MAX_LISTED_ASSIGNMENTS = 20;
const MAX_LISTED_PEOPLE = 50;
const TEAMS_FLAG = 'studio_v2_academy_teams';

class OrgAcademyError extends Error {
  constructor(readonly code: 'not_found' | 'denied' | 'invalid_request') {
    super(code);
    this.name = 'OrgAcademyError';
  }
}

export function createOrgAcademy(
  db: Kysely<AcademyOrgDatabase>,
  now: () => Date = () => new Date(),
  // The rollout flag does not authorize an organization. Stay off until the org entitlement is wired.
  isEntitled: (orgId: string) => Promise<boolean> = async () => false,
) {
  async function requireAdmin(orgId: string, actorId: string): Promise<{ name: string }> {
    const row = await db.selectFrom('organization_memberships as m')
      .innerJoin('organizations as o', 'o.organization_id', 'm.organization_id')
      .select(['o.name', 'm.role'])
      .where('m.organization_id', '=', orgId).where('m.actor_id', '=', actorId).where('m.state', '=', 'active').where('o.lifecycle', '=', 'active')
      .executeTakeFirst();
    // Not a member reads as not found; a member who is not an admin is denied.
    if (!row) throw new OrgAcademyError('not_found');
    if (row.role !== 'org:admin') throw new OrgAcademyError('denied');
    return { name: row.name.slice(0, 80) };
  }

  async function requireEntitledAdmin(orgId: string, actorId: string): Promise<void> {
    await requireAdmin(orgId, actorId);
    if (!(await isEntitled(orgId))) throw new OrgAcademyError('denied');
  }

  async function activeMembers(orgId: string): Promise<Map<string, string | null>> {
    const rows = await db.selectFrom('organization_memberships').select(['actor_id', 'display_name'])
      .where('organization_id', '=', orgId).where('state', '=', 'active').limit(10_000).execute();
    return new Map(rows.map((row) => [row.actor_id, row.display_name]));
  }

  async function groups(orgId: string) {
    const rows = await db.selectFrom('organization_groups as g')
      .leftJoin('organization_group_members as gm', 'gm.group_id', 'g.group_id')
      .leftJoin('organization_memberships as m', (join) => join.onRef('m.actor_id', '=', 'gm.actor_id').on('m.organization_id', '=', orgId).on('m.state', '=', 'active'))
      .select(['g.group_id', 'g.name', 'm.actor_id'])
      .where('g.organization_id', '=', orgId).where('g.deleted_at', 'is', null).limit(20_000).execute();
    const byGroup = new Map<string, { name: string; members: string[] }>();
    for (const row of rows) {
      const entry = byGroup.get(row.group_id) ?? { name: row.name, members: [] };
      if (row.actor_id) entry.members.push(row.actor_id);
      byGroup.set(row.group_id, entry);
    }
    return byGroup;
  }

  return {
    async overview(owner: string, orgId: string, period: 'week' | 'month' | 'quarter'): Promise<TeamOverview> {
      const org = await requireAdmin(orgId, owner);
      if (!(await isEntitled(orgId))) return { status: 'not_enabled', orgName: org.name, memberCount: 0 };
      const monthAgo = new Date(now().getTime() - 30 * 86_400_000);
      const [members, byGroup, totals] = await Promise.all([
        activeMembers(orgId), groups(orgId),
        db.selectFrom('academy_org_assignees as a').innerJoin('academy_org_assignments as s', 's.id', 'a.assignment_id')
          .innerJoin('organization_memberships as m', (join) => join
            .onRef('m.organization_id', '=', 's.organization_id').onRef('m.actor_id', '=', 'a.actor_id').on('m.state', '=', 'active'))
          .where('s.organization_id', '=', orgId)
          .select([
            sql<number>`count(distinct a.actor_id)::int`.as('contributors'),
            sql<number>`(count(distinct a.actor_id) filter (where a.status = 'in_progress'))::int`.as('inProgressContributors'),
            sql<number>`(count(distinct a.actor_id) filter (where a.certificate))::int`.as('certificateContributors'),
            sql<number>`(count(distinct a.actor_id) filter (where a.certificate and a.finished_at >= ${monthAgo}))::int`.as('monthlyCertificateContributors'),
            sql<number>`count(*)::int`.as('assigned'),
            sql<number>`(count(*) filter (where a.status = 'in_progress'))::int`.as('inProgress'),
            sql<number>`(count(*) filter (where a.certificate))::int`.as('certificates'),
            sql<number>`(count(*) filter (where a.certificate and a.finished_at >= ${monthAgo}))::int`.as('certificatesThisMonth'),
          ]).executeTakeFirstOrThrow(),
      ]);
      const canShowBreakdown = (subset: number, population: number) => (
        subset >= MIN_AGGREGATE_GROUP && population - subset >= MIN_AGGREGATE_GROUP
      );
      const canShowCertificates = canShowBreakdown(totals.certificateContributors, totals.contributors)
        && canShowBreakdown(totals.monthlyCertificateContributors, totals.certificateContributors);
      return {
        status: 'enabled', orgName: org.name, memberCount: members.size, period,
        tiles: {
          // Adoption and weekly activity need member contributions (spec 2796 §9); until they arrive these stay hidden.
          adoption: null, weeklyActive: null,
          tracksInProgress: canShowBreakdown(totals.inProgressContributors, totals.contributors)
            ? { total: totals.inProgress, assigned: totals.assigned, selfPicked: 0 } : null,
          certificates: canShowCertificates ? { total: totals.certificates, thisMonth: totals.certificatesThisMonth } : null,
        },
        roles: [],
        rows: [...byGroup.entries()].slice(0, 200).map(([groupId, group]) => ({
          groupId, name: group.name.slice(0, 60), people: group.members.length, roleLabel: null, adoptionPct: null, activeWeekly: null, topGap: null, track: null,
        })),
      };
    },

    /** One transaction: the assignment and every assignee row; people are resolved and deduplicated server-side. */
    async create(owner: string, orgId: string, input: AssignmentCreateRequest): Promise<{ id: string; people: number }> {
      await requireEntitledAdmin(orgId, owner);
      const track = findTrack(input.trackId);
      if (!track) throw new OrgAcademyError('invalid_request');
      const [members, byGroup] = await Promise.all([activeMembers(orgId), groups(orgId)]);
      const people = new Set<string>();
      const labels: string[] = [];
      for (const target of input.targets) {
        if (target.kind === 'role') throw new OrgAcademyError('invalid_request');
        if (target.kind === 'group') {
          const group = byGroup.get(target.groupId);
          if (!group) throw new OrgAcademyError('invalid_request');
          labels.push(group.name);
          for (const actor of group.members) people.add(actor);
        } else {
          for (const actor of target.actorIds) {
            if (!members.has(actor)) throw new OrgAcademyError('invalid_request');
            people.add(actor);
          }
          labels.push(`${target.actorIds.length} people`);
        }
      }
      if (people.size === 0 || people.size > MAX_ASSIGNED_PEOPLE) throw new OrgAcademyError('invalid_request');
      const id = randomUUID();
      await db.transaction().execute(async (trx) => {
        await trx.insertInto('academy_org_assignments').values({
          id, organization_id: orgId, track_id: track.id, target_label: labels.join(', ').slice(0, 120), due_at: input.dueAt, note: input.note, created_by: owner,
        }).execute();
        await trx.insertInto('academy_org_assignees').values([...people].map((actor) => ({ assignment_id: id, actor_id: actor })))
          .onConflict((oc) => oc.columns(['assignment_id', 'actor_id']).doNothing()).execute();
      });
      return { id, people: people.size };
    },

    async list(owner: string, orgId: string): Promise<AssignmentSummary[]> {
      await requireEntitledAdmin(orgId, owner);
      const [assignments, members] = await Promise.all([
        db.selectFrom('academy_org_assignments').selectAll().where('organization_id', '=', orgId).orderBy('created_at', 'desc').limit(MAX_LISTED_ASSIGNMENTS).execute(),
        activeMembers(orgId),
      ]);
      if (assignments.length === 0) return [];
      const rows = await db.selectFrom('academy_org_assignees').selectAll().where('assignment_id', 'in', assignments.map((row) => row.id))
        .orderBy(sql`CASE status WHEN 'finished' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END`).orderBy('actor_id').limit(50_000).execute();
      return assignments.map((assignment) => {
        const track = findTrack(assignment.track_id);
        const lessonCount = track?.lessons.length ?? 1;
        // A person who left the organization is no longer shown.
        const mine = rows.filter((row) => row.assignment_id === assignment.id && members.has(row.actor_id));
        const count = (status: string) => mine.filter((row) => row.status === status).length;
        return {
          id: assignment.id, track: { id: assignment.track_id, title: track?.title ?? assignment.track_id }, targetLabel: assignment.target_label,
          dueAt: assignment.due_at ? new Date(assignment.due_at).toISOString() : null,
          counts: { finished: count('finished'), inProgress: count('in_progress'), notStarted: count('not_started') },
          people: mine.slice(0, MAX_LISTED_PEOPLE).map((row) => ({
            actorId: row.actor_id, name: (members.get(row.actor_id) ?? 'Member').slice(0, 80), group: null,
            status: row.status as AssignmentSummary['people'][number]['status'], finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
            lessonsDone: Math.min(row.lessons_done, lessonCount), lessonCount, certificate: row.certificate,
          })),
          morePeople: Math.max(0, mine.length - MAX_LISTED_PEOPLE), nudgeable: mine.length - count('finished'),
          // Before/after medians need member contributions; ROI stays hidden until they exist.
          roi: null,
        };
      });
    },

    async plan(owner: string, orgId: string): Promise<null> {
      await requireEntitledAdmin(orgId, owner);
      return null;
    },
  };
}

export type OrgAcademy = ReturnType<typeof createOrgAcademy>;

/** Serves `academy.org.*` behind `studio_v2_academy_teams`; errors become App OS codes only. */
export function registerOrgAcademyOperations(academy: OrgAcademy): void {
  async function run(owner: PlatformOperationOwner, work: () => Promise<unknown>): Promise<AppOsCallReply> {
    if (!owner.flags[TEAMS_FLAG]) return appOsFailure('unavailable');
    try {
      return { ok: true, result: await work() };
    } catch (error: unknown) {
      if (error instanceof OrgAcademyError) return appOsFailure(error.code);
      console.warn('[academy] org operation failed', error instanceof Error ? error.name : 'unknown');
      return appOsFailure('unavailable');
    }
  }
  registerPlatformOperationHandler('academy.org.overview', (owner, input) => run(owner, () => academy.overview(owner.clerkUserId, input.orgId, input.period)));
  registerPlatformOperationHandler('academy.org.assignments.list', (owner, input) => run(owner, async () => ({ assignments: await academy.list(owner.clerkUserId, input.orgId) })));
  registerPlatformOperationHandler('academy.org.assignments.create', (owner, input) => run(owner, () => {
    const { orgId, ...request } = input;
    return academy.create(owner.clerkUserId, orgId, request);
  }));
  // Education plans are set up with the Matrix team (Contact us); none exists until then.
  registerPlatformOperationHandler('academy.org.plans.get', (owner, input) => run(owner, async () => ({ plan: await academy.plan(owner.clerkUserId, input.orgId) })));
}
