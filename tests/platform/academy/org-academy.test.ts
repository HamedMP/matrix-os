import { randomUUID } from 'node:crypto';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TeamOverviewSchema } from '@matrix-os/contracts/academy';
import { migrateAcademy } from '../../../packages/platform/src/academy/migration.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { bootstrapTeamOrgDatabase } from '../../../packages/platform/src/team/database.js';
import { createOrgAcademy, registerOrgAcademyOperations, type AcademyOrgDatabase } from '../../../packages/platform/src/academy/org-academy.js';
import { clearPlatformOperationHandlers, platformOperationHandlerFor } from '../../../packages/platform/src/public-api/operation-handlers.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

/**
 * Academy for teams (spec 2796 §9). Faults detected: a non-admin reading team aggregates or assigning,
 * a group under 5 shown with numbers, a former member listed with progress, an assignment that counts
 * a person twice, and the operations answering while studio_v2_academy_teams is off.
 */
const ORG = 'org_academy0000000000000001';
const ADMIN = 'user_admin';
const MEMBER = 'user_member';

describe('academy for teams', () => {
  let db: Kysely<AcademyOrgDatabase>;
  let groupId: string;
  let small: string;
  const enabled = (now?: () => Date) => createOrgAcademy(db, now, async () => true);

  async function member(actor: string, role = 'org:member', state = 'active', name: string | null = null) {
    await db.insertInto('organization_memberships').values({
      organization_id: ORG, actor_id: actor, membership_id: `orgmem_${actor}`, role, state: state as 'active', membership_epoch: 1, source_updated_at: new Date(), display_name: name,
    }).execute();
  }
  async function group(name: string, actors: string[]) {
    const id = randomUUID();
    await db.insertInto('organization_groups').values({ group_id: id, organization_id: ORG, name, created_by: ADMIN, created_at: new Date() }).execute();
    for (const actor of actors) await db.insertInto('organization_group_members').values({ group_id: id, actor_id: actor, added_by: ADMIN, added_at: new Date() }).execute();
    return id;
  }

  beforeEach(async () => {
    const instance = await createTestPGlite();
    db = new Kysely<AcademyOrgDatabase>({ dialect: instance.dialect });
    await bootstrapPlatformOrganizationDatabase(db as never);
    await bootstrapTeamOrgDatabase(db as never);
    await migrateAcademy(db as never);
    await db.insertInto('organizations').values({
      organization_id: ORG, name: 'Acme', slug: 'acme', ai_submission: 'members', lifecycle: 'active', source_updated_at: new Date(), verified_at: new Date(),
    }).execute();
    await member(ADMIN, 'org:admin', 'active', 'Nora K.');
    await member(MEMBER, 'org:member', 'active', 'Mei Chen');
    const engineers = ['user_e1', 'user_e2', 'user_e3', 'user_e4', 'user_e5'];
    for (const actor of engineers) await member(actor);
    await member('user_left', 'org:member', 'removed');
    groupId = await group('Platform', [...engineers, MEMBER, 'user_left']);
    small = await group('Legal', ['user_e1', 'user_e2']);
  });
  afterEach(async () => { clearPlatformOperationHandlers(); await db.destroy(); });

  it('gives admins aggregates only and hides numbers for groups under 5', async () => {
    const academy = enabled();
    const overview = await academy.overview(ADMIN, ORG, 'month');
    expect(overview).toMatchObject({ status: 'enabled', orgName: 'Acme', memberCount: 7 });
    if (overview.status !== 'enabled') throw new Error('expected enabled');
    expect(overview.rows.find((row) => row.groupId === groupId)).toMatchObject({ people: 6 });
    expect(overview.rows.find((row) => row.groupId === small)).toMatchObject({ people: 2, adoptionPct: null, activeWeekly: null, topGap: null });
    await expect(academy.overview(MEMBER, ORG, 'month')).rejects.toMatchObject({ code: 'denied' });
    await expect(academy.overview('user_stranger', ORG, 'month')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('assigns a track to a group and people once each, and lists current members only', async () => {
    const academy = enabled();
    const created = await academy.create(ADMIN, ORG, {
      trackId: 'agentic-coding', targets: [{ kind: 'group', groupId }, { kind: 'people', actorIds: [MEMBER, 'user_e1'] }], dueAt: null, note: 'Before Q1',
    });
    expect(created.people).toBe(6);
    const [summary] = await academy.list(ADMIN, ORG);
    expect(summary).toMatchObject({ track: { id: 'agentic-coding', title: 'Agentic coding' }, counts: { notStarted: 6, finished: 0, inProgress: 0 }, roi: null, nudgeable: 6 });
    expect(summary!.people.map((person) => person.actorId)).not.toContain('user_left');
    expect(summary!.people.find((person) => person.actorId === MEMBER)?.name).toBe('Mei Chen');
    await expect(academy.create(MEMBER, ORG, { trackId: 'agentic-coding', targets: [{ kind: 'group', groupId }], dueAt: null, note: '' })).rejects.toMatchObject({ code: 'denied' });
    await expect(academy.create(ADMIN, ORG, { trackId: 'nope', targets: [{ kind: 'group', groupId }], dueAt: null, note: '' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(academy.create(ADMIN, ORG, { trackId: 'agentic-coding', targets: [{ kind: 'people', actorIds: ['user_stranger'] }], dueAt: null, note: '' })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('withholds organization tiles until five distinct current members contribute', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const academy = enabled(() => now);
    const assign = (actorIds: string[]) => academy.create(ADMIN, ORG, {
      trackId: 'agentic-coding', targets: [{ kind: 'people', actorIds }], dueAt: null, note: '',
    });
    const first = await assign([MEMBER, 'user_e1', 'user_e2', 'user_e3', 'user_e4']);
    await assign([MEMBER]);
    await db.updateTable('academy_org_assignees').set({ status: 'finished', certificate: true, finished_at: now })
      .where('assignment_id', '=', first.id).where('actor_id', '=', 'user_e4').execute();
    await db.updateTable('organization_memberships').set({ state: 'removed' })
      .where('organization_id', '=', ORG).where('actor_id', '=', 'user_e4').execute();

    expect(await academy.overview(ADMIN, ORG, 'month')).toMatchObject({
      tiles: { tracksInProgress: null, certificates: null },
    });

    await assign(['user_e5']);
    await db.updateTable('academy_org_assignees').set({ status: 'finished', certificate: true, finished_at: now })
      .where('assignment_id', '=', first.id).where('actor_id', '=', MEMBER).execute();
    await db.updateTable('academy_org_assignees').set({ status: 'in_progress' })
      .where('assignment_id', '=', first.id).where('actor_id', '=', 'user_e1').execute();
    expect(await academy.overview(ADMIN, ORG, 'month')).toMatchObject({
      tiles: { tracksInProgress: null, certificates: null },
    });
  });

  it('only publishes totals with five contributors on both sides of each breakdown', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const academy = enabled(() => now);
    const actors = Array.from({ length: 15 }, (_, index) => `user_cohort_${index}`);
    for (const actor of actors) await member(actor);
    const assignment = await academy.create(ADMIN, ORG, {
      trackId: 'agentic-coding', targets: [{ kind: 'people', actorIds: actors }], dueAt: null, note: '',
    });
    await db.updateTable('academy_org_assignees').set({ status: 'in_progress' })
      .where('assignment_id', '=', assignment.id).where('actor_id', 'in', actors.slice(0, 5)).execute();
    await db.updateTable('academy_org_assignees').set({ status: 'finished', certificate: true, finished_at: now })
      .where('assignment_id', '=', assignment.id).where('actor_id', 'in', actors.slice(5, 15)).execute();
    expect(await academy.overview(ADMIN, ORG, 'month')).toMatchObject({
      tiles: { tracksInProgress: { total: 5, assigned: 15 }, certificates: null },
    });

    await db.updateTable('academy_org_assignees').set({ finished_at: new Date('2026-10-10T12:00:00Z') })
      .where('assignment_id', '=', assignment.id).where('actor_id', 'in', actors.slice(10)).execute();
    expect(await academy.overview(ADMIN, ORG, 'month')).toMatchObject({
      tiles: { tracksInProgress: { total: 5, assigned: 15 }, certificates: { total: 10, thisMonth: 5 } },
    });
  });

  it('validates the overview response for an organization with a long name', async () => {
    await db.updateTable('organizations').set({ name: 'a'.repeat(120) }).where('organization_id', '=', ORG).execute();
    const overview = await enabled().overview(ADMIN, ORG, 'month');
    expect(TeamOverviewSchema.parse(overview).orgName).toBe('a'.repeat(80));
  });

  it('offers Academy to admins without granting assignment or plan access', async () => {
    registerOrgAcademyOperations(createOrgAcademy(db));
    const owner = { clerkUserId: ADMIN, flags: { studio_v2_academy_teams: true } as never };
    const request = { orgId: ORG };
    await expect(platformOperationHandlerFor('academy.org.overview')!(owner, { ...request, period: 'month' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'not_enabled', orgName: 'Acme' } });
    await expect(platformOperationHandlerFor('academy.org.assignments.list')!(owner, request))
      .resolves.toMatchObject({ ok: false, error: { code: 'denied' } });
    await expect(platformOperationHandlerFor('academy.org.assignments.create')!(owner, {
      ...request, trackId: 'agentic-coding', targets: [{ kind: 'group', groupId }], dueAt: null, note: '',
    })).resolves.toMatchObject({ ok: false, error: { code: 'denied' } });
    await expect(platformOperationHandlerFor('academy.org.plans.get')!(owner, request))
      .resolves.toMatchObject({ ok: false, error: { code: 'denied' } });
  });

  it('answers unavailable while studio_v2_academy_teams is off', async () => {
    registerOrgAcademyOperations(createOrgAcademy(db));
    const handler = platformOperationHandlerFor('academy.org.overview')!;
    const off = await handler({ clerkUserId: ADMIN, flags: { studio_v2_academy_teams: false } as never }, { orgId: ORG, period: 'month' });
    expect(off).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const on = await handler({ clerkUserId: MEMBER, flags: { studio_v2_academy_teams: true } as never }, { orgId: ORG, period: 'month' });
    expect(on).toMatchObject({ ok: false, error: { code: 'denied' } });
  });
});
