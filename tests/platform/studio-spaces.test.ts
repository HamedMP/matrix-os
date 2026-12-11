import type { Kysely } from 'kysely';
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
});
