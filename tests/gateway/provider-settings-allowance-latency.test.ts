import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createProviderSettingsRoutes } from '../../packages/gateway/src/ai-providers/provider-settings-routes.js';
import { ProviderSettingsStore } from '../../packages/gateway/src/ai-providers/provider-settings-store.js';
import { bindNativeAccountMetadata } from '../../packages/gateway/src/ai-providers/native-account-metadata-binding.js';
import type { ClaudeNativeAccountMetadata } from '../../packages/gateway/src/ai-providers/claude-native-account-metadata.js';
import type { CodexNativeAccountReadOptions } from '../../packages/gateway/src/ai-providers/codex-native-account-metadata.js';
import { PROVIDER_SETTINGS_NOW as now } from './provider-settings-test-support.js';
import { terminalClaudeCanonicalFixture } from './fixtures/claude-terminal-auth.js';

it('serves the owner snapshot during a stalled allowance read and rechecks the late account before showing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'settings-allowance-'));
  const pending = Promise.withResolvers<ClaudeNativeAccountMetadata | null>();
  const codex = Promise.withResolvers<null>();
  const codexIdentity = bindNativeAccountMetadata({
    accountLabel: 'codex-owner@example.test', authMethod: 'terminal' as const,
    checkedAt: now.toISOString(), staleAfter: new Date(+now + 30_000).toISOString(),
  }, async () => true, 'codex-fixture-principal');
  const codexReader = vi.fn((options?: CodexNativeAccountReadOptions) =>
    options?.includeUsage === false ? Promise.resolve(codexIdentity) : codex.promise);
  const canonical = terminalClaudeCanonicalFixture();
  canonical.drivers.push({ ...canonical.drivers[1]!, id: 'codex', displayName: 'Codex' });
  const readSignedOut = vi.fn(async () => null);
  const reader = Object.assign(vi.fn(() => pending.promise), { readSignedOut });
  const verify = vi.fn(async () => true);
  const metadata: ClaudeNativeAccountMetadata = {
    accountLabel: 'owner@example.test', authMethod: 'terminal', checkedAt: now.toISOString(),
    staleAfter: new Date(+now + 30_000).toISOString(), connectionDetails: { email: 'owner@example.test' },
    usage: { kind: 'subscription_allowance', authority: 'provider_allowance', state: 'current', scope: 'account',
      usedBasisPoints: 4200, resetsAt: null, asOf: now.toISOString(), windows: [{ id: 'five_hour', label: '5h', usedBasisPoints: 4200, resetsAt: null }] },
  };
  bindNativeAccountMetadata(metadata, verify, 'fixture-principal');
  try {
    const store = new ProviderSettingsStore({ homePath: join(root, 'home'), privateRootPath: join(root, 'private'),
      now: () => now, providerSnapshotReader: { getSnapshot: async () => structuredClone(canonical) },
      claudeNativeAccountMetadataReader: reader, codexNativeAccountMetadataReader: codexReader });
    const routes = createProviderSettingsRoutes({ store, getPrincipal: () => ({userId: 'owner'}), canReadNativeAccountMetadata: () => true });
    const read = async () => {
      const response = await routes.request('/provider-settings?includeAllowanceWindows=true&includeClaudeAccountDetails=true');
      expect(response.status).toBe(200);
      return response.json();
    };
    const [first, concurrent] = await Promise.all([read(), read()]);
    for (const snapshot of [first, concurrent]) {
      expect(snapshot.harnesses.length).toBeGreaterThan(0);
      expect(snapshot.accessSources.find((source: {id: string}) => source.id === 'owner_claude_profile')?.usage?.windows).toBeUndefined();
    }
    expect(codexReader.mock.calls.filter(([options]) => options?.includeUsage !== false)).toHaveLength(1);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(readSignedOut).not.toHaveBeenCalled();
    pending.resolve(metadata);
    const refreshed = await read();
    expect(refreshed.accessSources).toContainEqual(expect.objectContaining({id: 'owner_claude_profile', usage: expect.objectContaining({windows: metadata.usage!.windows})}));
    verify.mockResolvedValue(false);
    expect(JSON.stringify(await read())).not.toContain('five_hour');
  } finally {
    codex.resolve(null);
    pending.resolve(null);
    await rm(root, {recursive: true, force: true});
  }
}, 4000);
