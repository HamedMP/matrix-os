import { sql, type Kysely } from 'kysely';
import { KyselyPGlite } from 'kysely-pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPlatformDb, type PlatformDB } from '../../packages/platform/src/db.js';
import { createStudioSpacesRepository, type StudioSpacesDatabase } from '../../packages/platform/src/studio-spaces/repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

const alice = 'user_alice';
const bob = 'user_bob';
const creation = 'af5feb72-9144-4d03-96fe-7c925706636c';
const computer = { kind: 'runtime', runtimeSlot: 'primary' } as const;
const linkedProject = { folder: { computer, path: 'projects/team' }, repoKey: 'github.com/owner/team' };
const chat = { kind: 'chat', computer, chatId: 'c1' } as const;
let db: PlatformDB;
let instance: InstanceType<typeof KyselyPGlite>;

beforeEach(async () => { ({ db, instance } = await createTestPlatformDb({ serializeTransactions: true })); });
afterEach(async () => { await destroyTestPlatformDb(db); });
const repo = () => createStudioSpacesRepository(db.kysely as unknown as Kysely<StudioSpacesDatabase>);

describe('Studio space persistence', () => {
  it('creates a space once and reads its link, colour and pin from a new repository', async () => {
    const repository = repo();
    const input = { name: 'Team', requestId: creation, linkedProject };
    const [first, retry] = await Promise.all([repository.create(alice, input), repository.create(alice, input)]);
    expect(first).toMatchObject({ status: 'ok', value: { name: 'Team', revision: 1, linkedProject, pinned: false, placement: { kind: 'all' } } });
    expect(retry).toEqual(first);
    if (first.status !== 'ok') throw new Error('Expected space creation');
    const { id } = first.value;
    expect(await repository.update(bob, { id, baseRevision: 1, name: 'Other' })).toEqual({ status: 'not_found' });
    expect(await repository.update(alice, { id, baseRevision: 1, name: 'Factory', color: 'cyan', pinned: true })).toMatchObject({ status: 'ok', value: { revision: 2 } });
    expect(await repository.update(alice, { id, baseRevision: 1, name: 'Stale' })).toEqual({ status: 'conflict' });
    expect(await repo().list(alice)).toEqual([expect.objectContaining({ id, name: 'Factory', color: 'cyan', pinned: true, linkedProject, revision: 2 })]);
    expect(await repo().list(bob)).toEqual([]);
  });

  it('keeps owner membership and exclusions distinct, then deletes the grouping without recreating it on retry', async () => {
    const repository = repo();
    const input = { name: 'Team', requestId: creation };
    const result = await repository.create(alice, input);
    if (result.status !== 'ok') throw new Error('Expected space creation');
    const { id } = result.value;
    expect(await repository.setMembership(alice, { id, baseRevision: 1, item: chat, present: true })).toMatchObject({ status: 'ok', value: { revision: 2 } });
    expect(await repo().members(alice, [chat])).toEqual([{ spaceId: id, item: chat, present: true }]);
    expect(await repo().members(bob, [chat])).toEqual([]);
    expect(await repository.setMembership(alice, { id, baseRevision: 2, item: chat, present: false })).toMatchObject({ status: 'ok', value: { revision: 3 } });
    expect(await repo().members(alice, [chat])).toEqual([{ spaceId: id, item: chat, present: false }]);
    expect(await repository.delete(alice, { id, baseRevision: 3 })).toEqual({ status: 'ok', value: { id } });
    expect(await repo().members(alice, [chat])).toEqual([]);
    expect(await repository.create(alice, input)).toEqual({ status: 'not_found' });
    expect(await repo().list(alice)).toEqual([]);
  });

  it('keeps identically named Herdr spaces distinct by computer, session and native ID', async () => {
    const repository = repo();
    const source = { kind: 'herdr', computer, session: 'default', spaceId: 's1' } as const;
    const first = await repository.mapHerdr(alice, { source, name: 'Factory' });
    const second = await repository.mapHerdr(alice, { source: { ...source, computer: { kind: 'runtime', runtimeSlot: 'laptop' } }, name: 'Factory' });
    expect(first).toMatchObject({ status: 'ok', value: { source, name: 'Factory' } });
    expect(second).toMatchObject({ status: 'ok' });
    expect(await repository.mapHerdr(alice, { source, name: 'New native name' })).toEqual(first);
    expect(await repo().list(alice)).toHaveLength(2);
  });

  it('restores pin, project and membership after the platform database is reopened', async () => {
    const repository = repo();
    const result = await repository.create(alice, { requestId: creation, name: 'Team', linkedProject });
    if (result.status !== 'ok') throw new Error('Expected space creation');
    const { id } = result.value;
    await repository.update(alice, { id, baseRevision: 1, pinned: true });
    await repository.setMembership(alice, { id, baseRevision: 2, item: chat, present: true });

    const disk = await instance.client.dumpDataDir();
    const reopened = await KyselyPGlite.create({ loadDataDir: disk });
    await destroyTestPlatformDb(db);
    db = createPlatformDb({ dialect: reopened.dialect });
    await db.ready;
    expect(await repo().list(alice)).toEqual([expect.objectContaining({ id, revision: 3, pinned: true, linkedProject })]);
    expect(await repo().members(alice, [chat])).toEqual([{ spaceId: id, item: chat, present: true }]);
  });

  it('ensures one owner Space for concurrent first opens and keeps its original checkout link', async () => {
    const repository = repo();
    const projectId = 'proj_factory';
    const otherFolder = { computer: { kind: 'runtime', runtimeSlot: 'laptop' } as const, path: 'clones/team' };
    const [first, second] = await Promise.all([
      repository.ensureProjectSpace(alice, { projectId, name: 'Team', ...linkedProject }),
      repository.ensureProjectSpace(alice, { projectId, name: 'Other checkout', folder: otherFolder }),
    ]);
    expect(first).toMatchObject({ status: 'ok', value: { linkedProject: { projectId }, revision: 1 } });
    expect(second).toEqual(first);
    if (first.status !== 'ok') throw new Error('Expected Space ensure');
    expect(await repo().list(alice)).toEqual([first.value]);
    expect(await repository.ensureProjectSpace(alice, { projectId, name: 'Other checkout', folder: otherFolder })).toEqual(first);
    expect(await repo().list(bob)).toEqual([]);
    expect(await repository.delete(alice, { id: first.value.id, baseRevision: 1 })).toEqual({ status: 'ok', value: { id: first.value.id } });
    expect(await repository.ensureProjectSpace(alice, { projectId, name: 'Other checkout', folder: otherFolder })).toEqual({ status: 'not_found' });
  });

  it('uses a unique legacy exact checkout and then prefers the saved Project ID', async () => {
    const repository = repo();
    const legacy = await repository.create(alice, { requestId: creation, name: 'Existing', linkedProject });
    const result = await repository.ensureProjectSpace(alice, { projectId: 'proj_factory', name: 'Team', folder: linkedProject.folder });
    if (legacy.status !== 'ok' || result.status !== 'ok') throw new Error('Expected Space reuse');
    expect(result.value).toMatchObject({ id: legacy.value.id, name: 'Existing', revision: 2,
      linkedProject: { ...linkedProject, projectId: 'proj_factory' } });

    await repository.create(alice, { requestId: '9630c1db-0ac6-4988-afba-c93e45d186c5', name: 'Another legacy link', linkedProject });
    expect(await repository.ensureProjectSpace(alice, { projectId: 'proj_factory', name: 'Team', folder: linkedProject.folder })).toEqual(result);
    expect(await repository.list(alice)).toHaveLength(2);
  });

  it('keeps only the verified Project tombstone when a reused legacy Space is deleted', async () => {
    const repository = repo();
    const projectId = 'proj_factory';
    const created = await repository.create(alice, { requestId: creation, name: 'Existing', linkedProject });
    const backfilled = await repository.ensureProjectSpace(alice, { projectId, name: 'Team', folder: linkedProject.folder });
    if (created.status !== 'ok' || backfilled.status !== 'ok') throw new Error('Expected Space reuse');
    expect(created.value.id).toBe(backfilled.value.id);
    await repository.delete(alice, { id: backfilled.value.id, baseRevision: backfilled.value.revision });
    expect(await repository.ensureProjectSpace(alice, {
      projectId, name: 'Another checkout', folder: { computer: { kind: 'runtime', runtimeSlot: 'laptop' }, path: 'checkouts/team' },
    })).toEqual({ status: 'not_found' });
    expect(await repo().list(alice)).toEqual([]);
    const { rows } = await sql<{ settings: unknown }>`SELECT settings FROM studio_spaces WHERE owner = ${alice}`.execute(db.kysely);
    expect(rows).toEqual([{ settings: { linkedProject: { projectId } } }]);
  });

  it('does not return a relinked automatic Space when opening its former Project', async () => {
    const repository = repo();
    const projectId = 'proj_factory';
    const request = { ...linkedProject, projectId, name: 'Team' };
    const created = await repository.ensureProjectSpace(alice, request);
    if (created.status !== 'ok') throw new Error('Expected Space creation');
    const { id, revision } = created.value;
    expect(await repository.update(alice, { id, baseRevision: revision, linkedProject: { folder: {
      ...linkedProject.folder, path: 'projects/unrelated',
    } } })).toMatchObject({ status: 'ok', value: { revision: 2 } });
    expect(await repository.ensureProjectSpace(alice, request)).toEqual({ status: 'not_found' });
    expect(await repository.list(alice)).toEqual([expect.objectContaining({
      id, revision: 2, linkedProject: { folder: { ...linkedProject.folder, path: 'projects/unrelated' } },
    })]);
  });

  it('suppresses automatic creation when multiple legacy links match the exact folder', async () => {
    const repository = repo();
    await repository.create(alice, { requestId: creation, name: 'First', linkedProject });
    await repository.create(alice, { requestId: '9630c1db-0ac6-4988-afba-c93e45d186c5', name: 'Second', linkedProject });
    const before = await repository.list(alice);
    expect(await repository.ensureProjectSpace(alice, { projectId: 'proj_factory', name: 'Team', folder: linkedProject.folder }))
      .toEqual({ status: 'ambiguous' });
    expect(await repository.list(alice)).toEqual(before);
  });
});
