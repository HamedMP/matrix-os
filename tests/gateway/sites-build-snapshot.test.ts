import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SiteDeploymentSchema } from '@matrix-os/contracts';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { installRecordPath } from '../../packages/gateway/src/store/community-installer.js';
import { tmpdir } from 'node:os';
import { BuildOrchestrator } from '../../packages/gateway/src/app-runtime/build-orchestrator.js';
import { createSiteRoutes } from '../../packages/gateway/src/sites/routes.js';
import { collectSiteFiles } from '../../packages/gateway/src/sites/bundle.js';
import { markAuthContextReady, setPlatformVerifiedPrincipal } from '../../packages/gateway/src/request-principal.js';
vi.mock('../../packages/gateway/src/sites/bundle.js', async importOriginal => {
 const actual = await importOriginal<typeof import('../../packages/gateway/src/sites/bundle.js')>();
 return { ...actual, collectSiteFiles: vi.fn(actual.collectSiteFiles) };
});
const STORE = { listingId: 'publisher:event', versionId: 'publisher:event@1.0.0', version: '1.0.0' };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
let home: string;
let dir: string;
async function writeInstallRecord(files: Record<string, string>) {
 const path = installRecordPath(home, 'event');
 await mkdir(dirname(path), { recursive: true });
 await writeFile(path, JSON.stringify({ ...STORE, capabilities: [], files }));
}
beforeEach(async () => {
 home = await mkdtemp(join(tmpdir(), 'sites-build-snapshot-')); dir = join(home, 'apps/event');
 await mkdir(dir, { recursive: true });
 await writeFile(join(dir, 'matrix.json'), JSON.stringify({ name: 'Event', slug: 'event', version: '1.0.0', runtime: 'vite', runtimeVersion: '1.0.0', publishing: {}, build: { install: 'node -e "process.exit(0)"', command: 'node build.mjs', output: 'dist', sourceGlobs: ['input.txt', 'build.mjs', 'matrix.json'] } }));
 await writeFile(join(dir, 'input.txt'), 'first');
 await writeFile(join(dir, 'build.mjs'), `import {mkdir,readFile,writeFile} from 'node:fs/promises';const generation=await readFile('input.txt','utf8');await mkdir('dist',{recursive:true});await writeFile('dist/index.html','<html>'+generation+'</html>');await writeFile('dist/style.css','/*'+generation+'*/');`);
});
afterEach(async () => { vi.mocked(collectSiteFiles).mockReset(); await rm(home, { recursive: true, force: true }); });
it('keeps a separate ordinary build from rewriting dist until public bytes finish collection', async () => {
 const collecting = Promise.withResolvers<void>(); const resume = Promise.withResolvers<void>();
 vi.mocked(collectSiteFiles).mockImplementation(async (appDir: string) => {
  const first = await readFile(join(appDir, 'dist/index.html'));
  collecting.resolve(); await resume.promise;
  const second = await readFile(join(appDir, 'dist/style.css'));
  return [{ path: 'index.html', contentType: 'text/html', body: first.toString('base64') }, { path: 'style.css', contentType: 'text/css', body: second.toString('base64') }];
 });
 const platform = { request: vi.fn(async (_slug: string, _method: string, _body: any) => ({ id: 'site' })) };
 const app = new Hono(); app.use('*', async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, 'owner'); await next(); });
 app.route('/', createSiteRoutes({ homePath: home, ownerIds: ['owner'], platform, submissions: null }));
 const publishing = app.request('/api/apps/event/site', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewedConfig: {} }) });
 let ordinary: Promise<unknown> | undefined;
 try {
  await vi.waitFor(() => expect(collectSiteFiles).toHaveBeenCalledOnce(), { timeout: 5000 }); await collecting.promise;
  await writeFile(join(dir, 'input.txt'), 'second');
  ordinary = new BuildOrchestrator({ concurrency: 1 }).build('event', dir);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = await Promise.race([ordinary.then(() => 'finished'), new Promise<string>(resolve => { timer = setTimeout(() => resolve('pending'), 1000); })]);
  if (timer) clearTimeout(timer);
  resume.resolve();
  expect((await publishing).status).toBe(200); await ordinary;
  const files = platform.request.mock.calls[0][2].files;
  expect(files.map((file: { body: string }) => Buffer.from(file.body, 'base64').toString())).toEqual(['<html>first</html>', '/*first*/']);
  expect(state).toBe('pending');
  expect(await readFile(join(dir, 'dist/style.css'), 'utf8')).toBe('/*second*/');
 } finally { resume.resolve(); await Promise.allSettled([publishing, ...(ordinary ? [ordinary] : [])]); }
}, 15000);

it.each([
 ['Store provenance', { installed_from: { store: STORE } }, true],
 ['legacy Store provenance without a release', { installed_from: { store: { listingId: 'publisher:event' } } }, false],
 ['community trust without Store provenance', { listingTrust: 'community' }, false],
])('shares only the recorded dist for %s without running manifest commands', async (_label, provenance, verifiable) => {
 const manifestPath = join(dir, 'matrix.json');
 const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
 await writeFile(manifestPath, JSON.stringify({ ...manifest, ...provenance }));
 const platform = { request: vi.fn(async (_slug: string, _method: string, _body: unknown) => ({ id: 'site' })) };
 const app = new Hono();
 app.use('*', async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, 'owner'); await next(); });
 app.route('/', createSiteRoutes({ homePath: home, ownerIds: ['owner'], platform, submissions: null }));
 const publish = () => app.request('/api/apps/event/site', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewedConfig: {} }) });
 const orchestrator = new BuildOrchestrator({ concurrency: 1 });
 const command = vi.spyOn(BuildOrchestrator.prototype as unknown as { runCommand: () => Promise<unknown> }, 'runCommand').mockRejectedValue(new Error('Host commands must not run'));
 try {
  expect(await orchestrator.build('event', dir)).toMatchObject({ ok: false, error: { code: 'prebuilt_required' } });
  const missing = await publish();
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ code: 'unverified_assets' });
  expect(platform.request).not.toHaveBeenCalled();
  await mkdir(join(dir, 'dist'));
  await writeFile(join(dir, 'dist/index.html'), '<html>Installed build</html>');
  await writeInstallRecord({ 'dist/index.html': sha('<html>Installed build</html>') });
  if (!verifiable) {
   // Nothing ties the folder to a Store release, so its files are not published.
   expect((await publish()).status).toBe(400);
   expect(platform.request).not.toHaveBeenCalled();
   return;
  }
  expect((await publish()).status).toBe(200);
  expect(platform.request.mock.calls[0]?.[2]).toMatchObject({
   files: [{ path: 'index.html', body: Buffer.from('<html>Installed build</html>').toString('base64') }],
  });
  expect(command).not.toHaveBeenCalled();
 } finally {
  command.mockRestore();
 }
});

it('publishes the static Store entry and its public assets from the app root without dist', async () => {
 await rm(dir, { recursive: true });
 await mkdir(dir);
 const manifest = { name: 'Event', slug: 'event', version: '1.0.0', runtime: 'static', runtimeVersion: '1.0.0', listingTrust: 'community', installed_from: { store: STORE } };
 await writeInstallRecord({
  'matrix.json': sha(JSON.stringify(manifest)), 'index.html': sha('<link rel="stylesheet" href="./assets/style.css"><script src="./src/client.js" defer></script><h1>Static Store app</h1>'),
  'assets/style.css': sha('h1{color:navy}'), 'src/client.js': sha('console.log(42);'), '.private.json': sha('{"private":true}'), 'source.ts': sha('export const originalSource = true;'),
 });
 await writeFile(join(dir, 'matrix.json'), JSON.stringify(manifest));
 await writeFile(join(dir, 'index.html'), '<link rel="stylesheet" href="./assets/style.css"><script src="./src/client.js" defer></script><h1>Static Store app</h1>');
 await mkdir(join(dir, 'assets'));
 await writeFile(join(dir, 'assets/style.css'), 'h1{color:navy}');
 await mkdir(join(dir, 'src'));
 await writeFile(join(dir, 'src/client.js'), 'console.log(42);');
 await writeFile(join(dir, '.private.json'), '{"private":true}');
 await writeFile(join(dir, 'source.ts'), 'export const originalSource = true;');
 await writeFile(join(home, 'outside.txt'), 'outside app');
 await symlink(join(home, 'outside.txt'), join(dir, 'outside.txt'));
 const platform = { request: vi.fn(async (_slug: string, _method: string, _body: unknown) => ({ id: 'site' })) };
 const build = { buildWithSnapshot: vi.fn() };
 const app = new Hono();
 app.use('*', async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, 'owner'); await next(); });
 app.route('/', createSiteRoutes({ homePath: home, ownerIds: ['owner'], platform, submissions: null, build }));

 const response = await app.request('/api/apps/event/site', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewedConfig: {} }) });
 expect(response.status).toBe(200);
 expect(build.buildWithSnapshot).not.toHaveBeenCalled();
 const { files } = SiteDeploymentSchema.parse(platform.request.mock.calls[0]?.[2]);
 expect(Object.fromEntries(files.map(file => [file.path, Buffer.from(file.body, 'base64').toString()]))).toEqual({
  'index.html': '<link rel="stylesheet" href="./assets/style.css"><script src="./src/client.js" defer></script><h1>Static Store app</h1>',
  'assets/style.css': 'h1{color:navy}',
  'src/client.js': 'console.log(42);',
 });
});
