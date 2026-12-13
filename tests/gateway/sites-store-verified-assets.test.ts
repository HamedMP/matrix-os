import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { SiteDeploymentSchema } from '@matrix-os/contracts';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSiteRoutes } from '../../packages/gateway/src/sites/routes.js';
import { installRecordPath } from '../../packages/gateway/src/store/community-installer.js';
import { markAuthContextReady, setPlatformVerifiedPrincipal } from '../../packages/gateway/src/request-principal.js';

// Outcome: sharing a Store-installed app on Matrix.page publishes exactly the files the Store
// installed for that release, and the owner sees how many before publishing.
// Faults detected: a note or data export the owner added to the app folder after install being
// uploaded; a Store app with no (or another release's) install record being published from the
// live folder; an edited file being published as if it were the reviewed release; a symlink
// swapped in for a recorded file being followed.

const STORE = { listingId: 'publisher:event', versionId: 'publisher:event@1.0.0', version: '1.0.0' };
const INDEX = '<link rel="stylesheet" href="./assets/style.css"><h1>Static Store app</h1>';
const STYLE = 'h1{color:navy}';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

let home: string;
let dir: string;
let manifestText: string;
let platform: { request: ReturnType<typeof vi.fn> };
let build: { buildWithSnapshot: ReturnType<typeof vi.fn> };
let app: Hono;

async function writeRecord(files: Record<string, string>, overrides: Record<string, unknown> = {}) {
 const path = installRecordPath(home, 'event');
 await mkdir(dirname(path), { recursive: true });
 await writeFile(path, JSON.stringify({ ...STORE, capabilities: [], declared: [], files, ...overrides }));
}
const releaseHashes = () => ({ 'matrix.json': sha(manifestText), 'index.html': sha(INDEX), 'assets/style.css': sha(STYLE) });
const publish = () => app.request('/api/apps/event/site', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewedConfig: {} }) });
function published(): Record<string, string> {
 const { files } = SiteDeploymentSchema.parse(platform.request.mock.calls[0]?.[2]);
 return Object.fromEntries(files.map(file => [file.path, Buffer.from(file.body, 'base64').toString()]));
}

beforeEach(async () => {
 home = await mkdtemp(join(tmpdir(), 'sites-store-assets-')); dir = join(home, 'apps/event');
 await mkdir(join(dir, 'assets'), { recursive: true });
 manifestText = JSON.stringify({ name: 'Event', slug: 'event', version: '1.0.0', runtime: 'static', runtimeVersion: '1.0.0', listingTrust: 'community', installed_from: { store: STORE } }) + '\n';
 await writeFile(join(dir, 'matrix.json'), manifestText);
 await writeFile(join(dir, 'index.html'), INDEX);
 await writeFile(join(dir, 'assets/style.css'), STYLE);
 platform = { request: vi.fn(async () => ({ id: 'site' })) };
 build = { buildWithSnapshot: vi.fn() };
 app = new Hono();
 app.use('*', async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, 'owner'); await next(); });
 app.route('/', createSiteRoutes({ homePath: home, ownerIds: ['owner'], platform: platform as never, submissions: null, build: build as never }));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it('publishes only the files the Store installed, never files added to the app folder later', async () => {
 await writeRecord(releaseHashes());
 await writeFile(join(dir, 'notes.txt'), 'private notes written after install');
 await writeFile(join(dir, 'export.json'), '{"customers":["private"]}');
 await writeFile(join(dir, 'assets/draft.html'), '<p>unpublished draft</p>');
 await mkdir(join(dir, 'backups-2026'));
 await writeFile(join(dir, 'backups-2026/data.json'), '{"private":true}');

 const response = await publish();

 expect(response.status).toBe(200);
 expect(build.buildWithSnapshot).not.toHaveBeenCalled();
 expect(published()).toEqual({ 'index.html': INDEX, 'assets/style.css': STYLE });
});

it('tells the owner how many Store release files a publish shares', async () => {
 await writeRecord(releaseHashes());
 await writeFile(join(dir, 'notes.txt'), 'private notes written after install');

 const response = await app.request('/api/apps/event/site/publish-files');

 expect(response.status).toBe(200);
 expect(await response.json()).toEqual({ verifiedFileCount: 2 });
});

it('reports no verified count for an app that is built at publish time', async () => {
 await writeFile(join(dir, 'matrix.json'), JSON.stringify({ name: 'Event', slug: 'event', version: '1.0.0', runtime: 'vite', runtimeVersion: '1.0.0', build: { command: 'node build.mjs', output: 'dist' } }));
 const response = await app.request('/api/apps/event/site/publish-files');
 expect(response.status).toBe(200);
 expect(await response.json()).toEqual({ verifiedFileCount: null });
});

it.each([
 ['no install record', async () => {}],
 ['a record for another release', async () => { await writeRecord(releaseHashes(), { versionId: 'publisher:event@0.9.0' }); }],
 ['a record for another listing', async () => { await writeRecord(releaseHashes(), { listingId: 'someone:else' }); }],
 ['a record that lists no files', async () => { await writeRecord({}); }],
 ['an unreadable record', async () => { const path = installRecordPath(home, 'event'); await mkdir(dirname(path), { recursive: true }); await writeFile(path, '{not json'); }],
])('refuses to publish a Store app with %s', async (_name, arrange) => {
 await arrange();

 const response = await publish();

 expect(response.status).toBe(400);
 expect(await response.json()).toEqual({ error: 'App needs a public build', code: 'unverified_assets' });
 expect(platform.request).not.toHaveBeenCalled();
 const count = await app.request('/api/apps/event/site/publish-files');
 expect(await count.json()).toEqual({ verifiedFileCount: null });
});

it('refuses to publish when a release file was edited after install', async () => {
 await writeRecord(releaseHashes());
 await writeFile(join(dir, 'index.html'), INDEX + '<p>my private phone number</p>');

 const response = await publish();

 expect(response.status).toBe(400);
 expect(await response.json()).toEqual({ error: 'App needs a public build', code: 'unverified_assets' });
 expect(platform.request).not.toHaveBeenCalled();
});

it('refuses to follow a link swapped in for a release file', async () => {
 await writeRecord(releaseHashes());
 await writeFile(join(home, 'outside.css'), STYLE);
 await rm(join(dir, 'assets/style.css'));
 await symlink(join(home, 'outside.css'), join(dir, 'assets/style.css'));

 const response = await publish();

 expect(response.status).toBe(400);
 expect(platform.request).not.toHaveBeenCalled();
});

it('publishes a prebuilt Store app from its recorded build output only', async () => {
 manifestText = JSON.stringify({ name: 'Event', slug: 'event', version: '1.0.0', runtime: 'vite', runtimeVersion: '1.0.0', build: { command: 'node build.mjs', output: 'dist' }, listingTrust: 'community', installed_from: { store: STORE } }) + '\n';
 await writeFile(join(dir, 'matrix.json'), manifestText);
 await mkdir(join(dir, 'dist'));
 await writeFile(join(dir, 'dist/index.html'), '<h1>Built</h1>');
 await writeFile(join(dir, 'dist/later.json'), '{"private":true}');
 await writeRecord({ 'matrix.json': sha(manifestText), 'index.html': sha(INDEX), 'dist/index.html': sha('<h1>Built</h1>') });

 const response = await publish();

 expect(response.status).toBe(200);
 expect(published()).toEqual({ 'index.html': '<h1>Built</h1>' });
 const count = await app.request('/api/apps/event/site/publish-files');
 expect(await count.json()).toEqual({ verifiedFileCount: 1 });
});
