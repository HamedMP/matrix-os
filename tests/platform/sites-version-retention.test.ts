import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SiteRecordSchema, type SiteRecord } from '@matrix-os/contracts';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createSitesService } from '../../packages/platform/src/sites/service.js';
import { eraseOwnerSites } from '../../packages/platform/src/sites/account-lifecycle.js';

const owner = { ownerId: 'user_retention', machineId: 'retention-runtime', appSlug: 'notes' };
const deployment = { title: 'Notes', slug: 'retained-notes', config: {}, files: ['index.html', 'assets/app.js'].map(path => ({
    path, contentType: path.endsWith('.html') ? 'text/html' : 'text/javascript', body: Buffer.from(path).toString('base64') })) };
let db: PlatformDB;
let objects: Map<string, Uint8Array>;
const storage = {
    async putObject(key: string, body: unknown) { objects.set(key, body as Uint8Array); return {}; },
    async getObject(key: string) { const bytes = objects.get(key); return { body: bytes ? new Blob([Buffer.from(bytes)]).stream() : null }; },
    async deleteObject(key: string) { objects.delete(key); },
};
const filesOf = (version: string) => [...objects.keys()].filter(key => key.includes(`/${version}/`));
const storedVersions = async (site: SiteRecord) => (await db.executor.selectFrom('public_site_versions').select('id')
    .where('site_id', '=', site.id).execute()).map(row => row.id).sort();
const ids = (site: SiteRecord) => site.versions.map(version => version.id);
/** Publishes through the real service until the retained history is exactly full. */
async function fullSite(service = createSitesService({ db, storage })) {
    let site!: SiteRecord;
    for (let count = 0; count < 50; count++) site = await service.deploy(owner, deployment);
    expect(site.versions).toHaveLength(50);
    return site;
}
beforeAll(async () => {
    db = (await createTestPlatformDb()).db;
    await insertUserMachine(db, { machineId: owner.machineId, clerkUserId: owner.ownerId, handle: 'retention', status: 'running', provisionedAt: new Date().toISOString() });
});
afterAll(async () => { await destroyTestPlatformDb(db); });
beforeEach(async () => { objects = new Map(); await db.executor.deleteFrom('public_site_aliases').execute(); await db.executor.deleteFrom('public_sites').execute(); });

it('keeps publishing at the same link and drops only the oldest version once history is full', async () => {
    const service = createSitesService({ db, storage });
    const full = await fullSite(service);
    const oldest = full.versions.at(-1)!.id;
    const next = await service.deploy(owner, deployment);

    expect(SiteRecordSchema.parse(next).versions).toHaveLength(50);
    expect({ id: next.id, url: next.url, revision: next.revision }).toEqual({ id: full.id, url: full.url, revision: full.revision + 1 });
    expect(ids(next)).toEqual([next.activeVersion, ...ids(full).filter(id => id !== oldest)]);
    expect(await storedVersions(next)).toEqual(ids(next).sort());
    await vi.waitFor(() => expect(filesOf(oldest)).toEqual([]));
    expect(objects.size).toBe(50 * deployment.files.length);
    expect((await service.asset(next.id, next.activeVersion!, 'index.html')).body.toString()).toBe('index.html');

    await expect(service.asset(next.id, oldest, 'index.html')).rejects.toMatchObject({ code: 'not_found' });
    await expect(service.rollback(owner, oldest, next.revision)).rejects.toMatchObject({ code: 'not_found' });
    expect((await service.rollback(owner, next.versions.at(-1)!.id, next.revision)).activeVersion).toBe(next.versions.at(-1)!.id);
});

it('keeps the version that was live until this publish, even when a rollback made it the oldest one', async () => {
    const service = createSitesService({ db, storage });
    const full = await fullSite(service);
    const [secondOldest, oldest] = ids(full).slice(-2);
    await service.rollback(owner, oldest!);
    const next = await service.deploy(owner, deployment);

    expect(next.activeVersion).not.toBe(oldest);
    expect(ids(next)).toContain(oldest);
    expect(ids(next)).not.toContain(secondOldest);
    await vi.waitFor(() => expect(filesOf(secondOldest!)).toEqual([]));
    expect((await service.asset(next.id, oldest!, 'assets/app.js')).body.toString()).toBe('assets/app.js');
    expect((await service.rollback(owner, oldest!)).activeVersion).toBe(oldest);
});

it.each([['upload failure', 'upload failed'], ['deadline', 'Site unavailable'], ['rolled-back commit', 'commit failed']] as const)('drops nothing when a publish into full history ends in %s', async (failure, message) => {
    const full = await fullSite();
    const before = [...objects.keys()].sort();
    const started = Date.now();
    if (failure === 'deadline') vi.useFakeTimers({ toFake: ['Date'], now: started });
    const failing = createSitesService({
        db: failure !== 'rolled-back commit' ? db : { ...db, transaction: fn => db.transaction(async trx => {
            const result = await fn(trx);
            if ((result as { status?: string } | undefined)?.status === 'published') throw new Error('commit failed');
            return result;
        }) },
        storage: { ...storage, async putObject(key: string, body: unknown) {
            await storage.putObject(key, body);
            if (failure === 'upload failure') throw new Error('upload failed');
            if (failure === 'deadline') vi.setSystemTime(started + 6000);
            return {};
        } },
    });
    try { await expect(failing.deploy(owner, deployment, { deadlineAt: started + 5000 + (failure === 'deadline' ? 0 : 60_000) })).rejects.toThrow(message); }
    finally { vi.useRealTimers(); }

    expect(await createSitesService({ db }).get(owner)).toEqual(full);
    expect(await storedVersions(full)).toEqual(ids(full).sort());
    expect([...objects.keys()]).toEqual(expect.arrayContaining(before));
});

it('does not wait for, or fail on, object deletion and leaves the bytes to account erasure', async () => {
    const full = await fullSite();
    const oldest = full.versions.at(-1)!.id;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bound = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(bound.signal);
    const deleted = vi.fn((_key: string, options?: { signal?: AbortSignal }) => new Promise<void>((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    try {
        const service = createSitesService({ db, storage: { ...storage, deleteObject: deleted } });
        const next = await service.deploy(owner, deployment);
        expect(ids(next)).not.toContain(oldest);
        expect(deleted.mock.calls.map(([key]) => key).sort()).toEqual(filesOf(oldest).sort());
        expect(timeout).toHaveBeenLastCalledWith(5000);
        expect(warning).not.toHaveBeenCalled();
        bound.abort();
        await vi.waitFor(() => expect(warning).toHaveBeenCalledTimes(deployment.files.length));
    } finally { timeout.mockRestore(); warning.mockRestore(); }
    expect(filesOf(oldest)).toHaveLength(deployment.files.length);
    await eraseOwnerSites(db, owner.ownerId, {
        async listObjects(prefix) { return { keys: [...objects.keys()].filter(key => key.startsWith(prefix)), nextCursor: null }; },
        async deleteObject(key) { objects.delete(key); }, async abortOwnerMultipartUploads() {},
    });
    expect(objects.size).toBe(0);
});
