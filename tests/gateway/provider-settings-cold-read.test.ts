import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ProviderSettingsSnapshotSchema } from '@matrix-os/contracts';
import { ProviderSettingsStore } from '../../packages/gateway/src/ai-providers/provider-settings-store.js';
import { createProviderSettingsRoutes } from '../../packages/gateway/src/ai-providers/provider-settings-routes.js';
import { initialProviderSettingsConfiguration } from '../../packages/gateway/src/ai-providers/provider-settings-persistence.js';
import { providerSettingsCanonicalFixture, PROVIDER_SETTINGS_NOW as now } from './provider-settings-test-support.js';

it('serves saved routes while discovery is blocked and streams the completed snapshot on the same owner request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'settings-discovery-'));
  const release = Promise.withResolvers<void>();
  const canonical = providerSettingsCanonicalFixture();
  const getSnapshot = vi.fn(async () => { await release.promise; return structuredClone(canonical); });
  try {
    const store = new ProviderSettingsStore({homePath: join(root,'home'), privateRootPath: join(root,'private'), now: () => now, providerSnapshotReader:{getSnapshot}});
    const saved = initialProviderSettingsConfiguration(canonical);
    await mkdir(dirname(store.configurationPath), {recursive:true});
    await writeFile(store.configurationPath, JSON.stringify(saved));
    const app = createProviderSettingsRoutes({store, getPrincipal: () => ({userId:'owner'}), canReadNativeAccountMetadata: () => true});
    const stream = await app.request('/provider-settings', {headers:{accept:'text/event-stream'}});
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const body = stream.body!.getReader();
    const decode = new TextDecoder();
    const first = decode.decode((await body.read()).value);
    expect(first).toContain('event: preview');
    const start = performance.now();
    const ordinary = await app.request('/provider-settings');
    const preview = ProviderSettingsSnapshotSchema.parse(await ordinary.json());
    expect(performance.now()-start).toBeLessThan(1000);
    expect(preview.access.mode).toBe('read_only');
    expect(preview.supportedActions).toEqual([]);
    expect(preview.harnesses.map(row=>row.id)).toEqual(saved.harnesses.map(row=>row.id));
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    release.resolve();
    let tail = '';
    for (;;) { const {value,done}=await body.read(); if(done) break; tail+=decode.decode(value,{stream:true}); }
    expect(tail).toContain('event: snapshot');
    expect(tail).not.toContain('event: error');
  } finally { release.resolve(); await rm(root,{recursive:true,force:true}); }
}, 4000);
