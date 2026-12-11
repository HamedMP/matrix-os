import { createMatrixClient, type ClientAuth } from '@matrix-os/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createStudioSpacesController } from '../../packages/ui/src/studio/shell/studio-spaces.js';
import { migrateLegacyStudioSpaces } from '../../packages/ui/src/studio/shell/studio-spaces-migration.js';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { clearPlatformOperationHandlers } from '../../packages/platform/src/public-api/operation-handlers.js';
import { startStudioSpaces } from '../../packages/platform/src/studio-spaces/startup.js';
import { appOrigin } from '../../packages/platform/src/origins.js';
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from './proxy-routing-test-utils.js';

const alice = 'user_alice';
const bob = 'user_bob';
const env = { ...process.env, MATRIX_FLAGS: 'studio_v2,studio_v2_api' };
const origin = appOrigin(env);
const deviceId = 'c25c1b02-8e4a-474b-8652-9908a340c220';
const linkedProject = { folder: { computer: { kind: 'native', deviceId, sshHost: null }, path: '/home/alice/team' }, repoKey: 'github.com/owner/team' } as const;
let db: PlatformDB;

beforeEach(async () => { db = await setupProxyRoutingTest(); });
afterEach(async () => {
  clearPlatformOperationHandlers();
  await cleanupProxyRoutingTest(db);
});

it('publishes the Web create result before opening and rereads the same linked folder with Electron auth', async () => {
  startStudioSpaces(db);
  const target = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123', env,
    clerkAuth: createClerkAuth({ verifyToken: async (token) => ({ sub: token === 'bob-token' ? bob : alice }) }),
  } as never);
  const client = (auth: ClientAuth, originMode?: 'same' | 'cross') => createMatrixClient({
    platformUrl: origin, auth, fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      if (originMode) {
        headers.set('cookie', '__session=web-token');
        headers.set('origin', originMode === 'same' ? origin : 'https://other.example');
        headers.set('sec-fetch-site', originMode === 'same' ? 'same-origin' : 'cross-site');
      }
      return target.request(String(input), { ...init, headers });
    },
  });
  const web = client({ kind: 'session' }, 'same');
  const cross = client({ kind: 'session' }, 'cross');
  const electron = client({ kind: 'bearer', token: 'electron-token' });
  const other = client({ kind: 'bearer', token: 'bob-token' });
  const webSpaces = createStudioSpacesController();
  const electronSpaces = createStudioSpacesController();
  const input = { name: 'Factory', requestId: 'b6f1350d-5135-428b-a769-1cc6e3fcddde', linkedProject };
  try {
    webSpaces.bind(alice, web.studio.spaces);
    await expect(cross.studio.spaces.create(input)).rejects.toMatchObject({ code: 'denied' });
    const observed: string[] = [];
    const unsubscribe = webSpaces.subscribe(() => observed.push(...webSpaces.getSnapshot().spaces.map(({ id }) => id)));
    const created = await webSpaces.create(input);
    expect(observed).toContain(created.id);
    expect(webSpaces.getSnapshot().spaces).toContainEqual(created);
    expect(created.linkedProject).toEqual(linkedProject);
    unsubscribe();

    electronSpaces.bind(alice, electron.studio.spaces);
    await electronSpaces.refresh();
    expect(electronSpaces.getSnapshot().spaces).toEqual([created]);
    const pinned = await electron.studio.spaces.update({ id: created.id, baseRevision: created.revision, pinned: true });
    await webSpaces.refresh();
    expect(webSpaces.getSnapshot().spaces).toEqual([pinned]);
    expect(await other.studio.spaces.list({})).toEqual({ spaces: [] });

    const item = { kind: 'chat', computer: linkedProject.folder.computer, chatId: 'original-chat' } as const;
    const legacy = {
      version: 1, spaces: [{ id: 'us_factory', computer: 'local', name: 'Imported', color: 'blue' }],
      colors: { us_factory: 'magenta' }, members: { 'original-chat': 'us_factory', 'offline-chat': 'us_factory' },
    };
    const authority = electronSpaces.captureAuthority();
    if (!authority) throw new Error('Expected owner binding');
    const migrate = () => migrateLegacyStudioSpaces(electronSpaces, {
      authority, deviceId, raw: legacy, computers: [{ key: 'local', computer: item.computer }], items: [{ key: 'original-chat', item }],
      pinnedIds: ['us_factory'], herdr: [],
    });
    expect(await migrate()).toEqual({ unresolved: ['offline-chat'] });
    const imported = electronSpaces.getSnapshot().spaces.find((space) => space.source.kind === 'legacy');
    expect(imported).toMatchObject({ name: 'Imported', color: 'magenta', pinned: true });
    if (!imported) throw new Error('Expected imported space');
    expect(await electronSpaces.members([item])).toEqual([{ spaceId: imported.id, item, present: true }]);
    await electronSpaces.setMembership({ id: imported.id, baseRevision: imported.revision, item, present: false });
    expect(await migrate()).toEqual({ unresolved: ['offline-chat'] });
    expect(await electronSpaces.members([item])).toEqual([{ spaceId: imported.id, item, present: false }]);

    const queuedController = new AbortController();
    let release!: () => void;
    let committed!: () => void;
    const afterCommit = new Promise<void>((resolve) => { committed = resolve; });
    const delay = new Promise<void>((resolve) => { release = resolve; });
    const committedController = new AbortController();
    const delayedClient = { ...electron.studio.spaces, create: async (...args: Parameters<typeof electron.studio.spaces.create>) => {
      const result = await electron.studio.spaces.create(...args);
      committed();
      await delay;
      return result;
    } };
    electronSpaces.bind(alice, delayedClient);
    expect(electronSpaces.captureAuthority()).not.toBe(authority);
    const firstWrite = electronSpaces.create({ name: 'Committed', requestId: '94dfdf6e-e9b6-4bdb-b7de-63682477f2a2' }, { signal: committedController.signal });
    const secondWrite = electronSpaces.create({ name: 'Cancelled', requestId: '93fed523-88a5-43ab-b763-d7862fce6bfe' }, { signal: queuedController.signal });
    const firstCheck = expect(firstWrite).rejects.toMatchObject({ name: 'AbortError' });
    const secondCheck = expect(secondWrite).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await afterCommit;
      committedController.abort();
      queuedController.abort();
    } finally { release(); }
    await Promise.all([firstCheck, secondCheck]);
    expect(electronSpaces.getSnapshot().spaces).toEqual([expect.objectContaining({ name: 'Committed' })]);
    expect((await electron.studio.spaces.list({})).spaces.map(({ name }) => name).sort()).toEqual(['Committed', 'Factory', 'Imported']);
  } finally {
    webSpaces.bind(null, null);
    electronSpaces.bind(null, null);
    for (const instance of [web, cross, electron, other]) instance.dispose();
  }
});

it('allows legacy folder edits while only the verified writer can establish a Project link', async () => {
  const repository = startStudioSpaces(db);
  const target = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123', env,
    clerkAuth: createClerkAuth({ verifyToken: async () => ({ sub: alice }) }),
  } as never);
  const write = async (operation: 'create' | 'update', body: unknown) =>
    (await target.request(`${origin}/api/v1/studio.spaces.${operation}`, {
      method: 'POST', headers: { authorization: 'Bearer electron-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })).json();
  const input = { name: 'Factory', requestId: 'b6f1350d-5135-428b-a769-1cc6e3fcddde', linkedProject };
  expect(await write('create', { ...input, linkedProject: { ...linkedProject, projectId: 'proj_unverified' } }))
    .toMatchObject({ ok: false, error: { code: 'invalid_request' } });
  expect(await repository.list(alice)).toEqual([]);
  expect(await write('create', input)).toMatchObject({ ok: true, result: { revision: 1, linkedProject } });
  const accepted = await repository.ensureProjectSpace(alice, { ...linkedProject, name: 'Factory', projectId: 'proj_verified' });
  if (accepted.status !== 'ok') throw new Error('Expected a verified Project link');
  const { id, revision } = accepted.value;
  expect(await write('update', { id, baseRevision: revision, linkedProject: { ...linkedProject, projectId: 'proj_unverified' } }))
    .toMatchObject({ ok: false, error: { code: 'invalid_request' } });
  expect(await repository.list(alice)).toEqual([accepted.value]);
  expect(await write('update', { id, baseRevision: revision, linkedProject }))
    .toMatchObject({ ok: true, result: { linkedProject: { ...linkedProject, projectId: 'proj_verified' } } });
});
