import { describe, it, expect } from 'vitest';
import { extractProviderDeviceCode } from '../../packages/gateway/src/ai-providers/provider-workflow-native.js';
describe('native device login extraction', () => {
  it('accepts only a known login URL and nearby code, never arbitrary native text', () => {
    expect(extractProviderDeviceCode('Open https://auth.openai.com/codex/device\nEnter code ABCD-EFGH')).toEqual({ authorizationUrl: 'https://auth.openai.com/codex/device', deviceCode: 'ABCD-EFGH' });
    expect(extractProviderDeviceCode('https://evil.example/ ABCD-EFGH sk-secret')).toBeNull();
    expect(extractProviderDeviceCode('https://auth.openai.com.evil.example/ ABCD-EFGH')).toBeNull();
  });
});

import { vi } from 'vitest';
import { createNativeProviderWorkflowAdapters } from '../../packages/gateway/src/ai-providers/provider-workflow-native.js';
import { createClaudeModelCatalogSource } from '../../packages/gateway/src/chat/claude-model-catalog.js';
import type { ProviderSettingsStoreWriter } from '../../packages/gateway/src/ai-providers/provider-settings-store.js';
import { ProviderSettingsStoreError } from '../../packages/gateway/src/ai-providers/provider-settings-errors.js';
import type { TerminalRuntimeSocketClient } from '@matrix-os/terminal-runtime';
const ref = { workspaceId: 'tws_11111111111111111111111111111111', tabId: 'tt_11111111111111111111111111111111' };
function nativeFixture(kind: 'codex' | 'claude' | 'hermes' | 'openclaw' | 'pi' | 'opencode' = 'codex') {
  const row = { id: `harness_${kind}`, harness: kind, displayName: kind, installState: kind === 'codex' ? 'installed' : 'missing', authState: 'unknown', loginMethods: ['terminal'], selectedAccountId: null,
    route: { kind: 'fixed', providerId: 'anthropic', modelId: 'claude-sonnet-5' } };
  const snapshot = { revision: 0, access: { mode: 'writable' }, harnesses: [row], harnessCatalog: [], accounts: [], accessSources: [] };
  const store = { getSnapshot: vi.fn(async () => snapshot), completeClaudeNativeLogin: vi.fn(async () => ({ kind: "snapshot", snapshot })), mutate: vi.fn(async () => ({ kind: 'login_attempt', snapshot, attempt: { action: { kind: 'open_terminal', terminalSessionId: `${ref.workspaceId}:${ref.tabId}` } } })) } as unknown as ProviderSettingsStoreWriter;
  let observer: Parameters<TerminalRuntimeSocketClient['attach']>[0];
  const close = vi.fn(); const order: string[] = [];
  const terminal = { ensureWorkspace: vi.fn(async () => ({ id: ref.workspaceId })), createTab: vi.fn(async () => ({ id: ref.tabId, workspaceId: ref.workspaceId, incarnation: 'ti_11111111111111111111111111111111' })), listWorkspaces: vi.fn(async () => [{ tabs: [{ id: ref.tabId, workspaceId: ref.workspaceId, incarnation: 'ti_11111111111111111111111111111111' }] }]), getCommandResult: vi.fn(async () => ({ state: 'exited', exitCode: 0 })), terminateTab: vi.fn(async () => { order.push('terminate'); }), attach: vi.fn(input => { observer = input; return { close, send: vi.fn() }; }) } as unknown as Pick<TerminalRuntimeSocketClient, 'ensureWorkspace' | 'createTab' | 'listWorkspaces' | 'terminateTab' | 'attach' | 'getCommandResult'>;
  return { store, terminal, row, observer: () => observer, order };
}
it('rejects a native terminal login before mutation when exact command results are unavailable', async () => {
  const f = nativeFixture();
  delete (f.terminal as Partial<TerminalRuntimeSocketClient>).getCommandResult;
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal });
  await expect(adapter!.start({ request: { harnessInstanceId: 'harness_codex', kind: 'login', method: 'terminal', idempotencyKey: 'missing-result' }, publish: vi.fn(), registerCleanup: vi.fn() })).rejects.toThrow('unavailable');
  expect(f.store.mutate).not.toHaveBeenCalled();
});
it.each(['missing-install', 'missing-method', 'wrong-provider', 'wrong-method'] as const)('refuses unqualified official Terminal starts before mutation: %s', async mode => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  if (mode === 'missing-install') f.row.installState = 'missing';
  if (mode === 'missing-method') f.row.loginMethods = [];
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    hostControl: { available: false, run: vi.fn() } });
  await expect(adapter!.start({ registerCleanup: vi.fn(),
    connectionOption: { id: 'chosen', providerId: mode === 'wrong-provider' ? 'openai' : 'anthropic', authKind: 'subscription',
      billingKind: 'subscription', executionKind: 'native', availability: 'available', method: mode === 'wrong-method' ? 'device_code' : 'terminal' },
    request: { harnessInstanceId: f.row.id, kind: 'login', method: 'terminal', idempotencyKey: 'invalid-terminal-choice' }, publish: vi.fn() })).rejects.toThrow('unavailable');
  expect(f.store.mutate).not.toHaveBeenCalled(); expect(f.terminal.createTab).not.toHaveBeenCalled();
});
describe('native workflow runtime wiring', () => {
  it('does not treat exit zero as verified authentication without exact credential observation', async () => {
    const f = nativeFixture('claude'); f.row.installState = 'installed'; const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
    const publish = vi.fn(); const running = await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'exact' }, publish });
    expect(running.terminalSessionId).toBe(`${ref.workspaceId}:${ref.tabId}`);
    f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'failed', safeFailure: 'unavailable' }));
  });
  it('stops the host cgroup on both sides of exact foreground tab reaping', async () => {
    const f = nativeFixture('hermes'); const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, genericWriter: { acquire: async () => async () => {} } as never, hostControl: { available: true, run: async () => { f.order.push('host-cancel'); } } });
    expect(adapter!.install).toBe(true);
    const running = await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_hermes', kind: 'install', idempotencyKey: 'install' }, publish: vi.fn() });
    await running.cancel(); expect(f.order).toEqual(['host-cancel', 'terminate', 'host-cancel']);
  });
});

it('reaps the newly opened native login when terminal identity lookup fails', async () => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  vi.mocked(f.terminal.listWorkspaces).mockRejectedValueOnce(new Error('synthetic lookup failure'));
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
  await expect(adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'lookup-failure' }, publish: vi.fn() })).rejects.toThrow();
  expect(f.terminal.terminateTab).toHaveBeenCalledWith(ref, undefined);
});
it('retains deadline cleanup after a transient stream cleanup failure', async () => {
  vi.useFakeTimers();
  try {
    const f = nativeFixture('claude'); f.row.installState = 'installed';
    vi.mocked(f.terminal.getCommandResult).mockResolvedValue({ state: 'running' });
    vi.mocked(f.terminal.terminateTab).mockRejectedValueOnce(new Error('synthetic transport failure'));
    const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
    const publish = vi.fn();
    await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'cleanup-retry' }, publish });
    f.observer().onError(new Error('synthetic stream failure'));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.terminal.terminateTab).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith({ state: 'expired', safeFailure: 'expired' });
  } finally { vi.useRealTimers(); }
});
it('does not declare expiry until failed deadline cleanup is retried successfully', async () => {
  vi.useFakeTimers();
  try {
    const f = nativeFixture('claude'); f.row.installState = 'installed';
    vi.mocked(f.terminal.getCommandResult).mockResolvedValue({ state: 'running' });
    vi.mocked(f.terminal.terminateTab).mockRejectedValueOnce(new Error('synthetic deadline failure'));
    const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
    const publish = vi.fn();
    await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'expiry-retry' }, publish });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(publish).not.toHaveBeenCalledWith({ state: 'expired', safeFailure: 'expired' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.terminal.terminateTab).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith({ state: 'expired', safeFailure: 'expired' });
  } finally { vi.useRealTimers(); }
});

it('retains the native profile lease until observed exit or successful reaping, including failed deadline cleanup', async () => {
  vi.useFakeTimers();
  try {
    const f = nativeFixture(); f.row.installState = 'missing';
    const release = vi.fn(); const acquire = vi.fn(async () => release);
    const profileGuard = { acquire, run: vi.fn() };
    const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, profileGuard, hostControl: { available: false, run: vi.fn() } });
    await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_codex', kind: 'install', idempotencyKey: 'lease' }, publish: vi.fn() });
    expect(acquire).toHaveBeenCalledWith('codex', { kind: 'write', durable: true }); expect(release).not.toHaveBeenCalled();
    vi.mocked(f.terminal.terminateTab).mockRejectedValueOnce(new Error('synthetic reap failure'));
    await vi.advanceTimersByTimeAsync(600000); expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30000); expect(release).toHaveBeenCalledOnce();
    expect(vi.mocked(f.terminal.createTab).mock.calls[0]![1]).toMatchObject({ agent: { providerId: 'codex' }, name: expect.stringMatching(/^provider-workflow-native-codex-install-/) });
  } finally { vi.useRealTimers(); }
});
it('releases a profile on observed native exit and reaps an ambiguous launch before releasing', async () => {
  const f = nativeFixture(); f.row.installState = 'missing';
  const release = vi.fn();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, profileGuard: { acquire: async () => release, run: vi.fn() }, hostControl: { available: false, run: vi.fn() } });
  await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_codex', kind: 'install', idempotencyKey: 'exit-lease' }, publish: vi.fn() });
  f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 1, terminalRef: ref }); expect(release).toHaveBeenCalledOnce();
  release.mockClear();
  vi.mocked(f.terminal.createTab).mockImplementationOnce(async (_workspace, input) => {
    vi.mocked(f.terminal.listWorkspaces).mockResolvedValueOnce([{ tabs: [{ ...ref, id: ref.tabId, name: input.name, incarnation: 'ti_11111111111111111111111111111111' }] }] as unknown as Awaited<ReturnType<typeof f.terminal.listWorkspaces>>);
    throw new Error('synthetic lost launch reply');
  });
  await expect(adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_codex', kind: 'install', idempotencyKey: 'lost-reply' }, publish: vi.fn() })).rejects.toThrow();
  expect(f.terminal.terminateTab).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
});

it('successful Terminal login selects its exact native account before reporting success', async () => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  Object.assign(f.row, { enabled: false });
  const onLoginSucceeded = vi.fn();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, onLoginSucceeded, hostControl: { available: false, run: vi.fn() } });
  const publish = vi.fn();
  await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'connect-off' }, publish });
  Object.assign(await f.store.getSnapshot(), {
    accounts: [{ id: 'owner_claude_profile', providerId: 'anthropic', accessSourceId: 'owner_claude_profile', authMethod: 'terminal', authState: 'authenticated' }],
    accessSources: [{ id: 'owner_claude_profile', kind: 'provider_account', fundingKind: 'owner_account', providerId: 'anthropic', accountId: 'owner_claude_profile', eligibleModelIds: ['claude-sonnet-5'] }],
  });
  f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'succeeded', safeFailure: null }));
  expect(f.store.completeClaudeNativeLogin).toHaveBeenCalledWith(expect.objectContaining({ harnessInstanceId: 'harness_claude', expectedRevision: 0 }));
  expect(f.store.mutate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'set_harness_enabled' }));
  expect(onLoginSucceeded).toHaveBeenCalledExactlyOnceWith("claude");
  expect(onLoginSucceeded.mock.invocationCallOrder[0]).toBeLessThan(publish.mock.invocationCallOrder.at(-1)!);
});
it.each(['unverified-profile', 'replaced-harness', 'owner-denied'] as const)('does not confirm Terminal consent from stale or unverified native state: %s', async mode => {
  const f = nativeFixture('claude'); f.row.installState = 'installed'; const snapshot = await f.store.getSnapshot();
  Object.assign(f.row, { enabled: false, authState: mode === 'unverified-profile' ? 'unknown' : 'authenticated', localObservation: { state: 'present_unverified' } });
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
  const publish = vi.fn();
  await adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id, kind: 'login', method: 'terminal', idempotencyKey: 'fresh-native-readback' }, publish });
  if (mode === 'replaced-harness') f.row.id = 'other-claude-harness';
  if (mode === 'owner-denied') Object.assign(snapshot.access, { mode: 'read_only' });
  f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'failed', safeFailure: 'unavailable' }));
  expect(f.store.mutate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'set_harness_enabled' }));
});
it('a verified key deliberately enables an Off harness, while rejected keys leave it Off', async () => {
  const f = nativeFixture(); Object.assign(f.row, { enabled: false });
  const verify = vi.fn().mockRejectedValueOnce(new Error('rejected')).mockResolvedValueOnce(undefined);
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() }, verifyKeys: { codex: verify } });
  const key = { harnessInstanceId: 'harness_codex', providerId: 'openai' as const, apiKey: 'synthetic-test' };
  await expect(adapter!.verifyKey!(key)).rejects.toThrow();
  expect(f.store.mutate).not.toHaveBeenCalled();
  await adapter!.verifyKey!(key);
  expect(f.store.mutate).toHaveBeenCalledWith(expect.objectContaining({ type: 'set_harness_enabled', enabled: true }));
});

it.each(['pi', 'opencode', 'hermes', 'openclaw'] as const)('rejects unqualified %s legacy V1 subscription starts before native mutation', async kind => {
  const f = nativeFixture(kind); f.row.installState = 'installed';
  const connection = { capabilities: vi.fn().mockResolvedValue({ login: true, apiKey: true }), start: vi.fn(), verifyKey: vi.fn(), close: vi.fn() };
  const reuse = vi.fn();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    piConnection: connection as never, opencodeConnection: connection as never, hermesConnection: connection as never,
    openclawConnection: connection as never, hermesCodexReuse: reuse, hostControl: { available: false, run: vi.fn() } });
  expect(adapter!.loginMethods).toEqual([]);
  for (const method of ['device_code', 'existing_codex', 'terminal'] as const) {
    await expect(adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id,
      kind: 'login', method, idempotencyKey: `unqualified-${method}` }, publish: vi.fn() })).rejects.toThrow('unavailable');
  }
  expect(connection.start).not.toHaveBeenCalled(); expect(reuse).not.toHaveBeenCalled();
  expect(f.store.mutate).not.toHaveBeenCalled(); expect(f.terminal.createTab).not.toHaveBeenCalled();
});

it('does not advertise OpenClaw key auth until installed, then uses supported Settings capability', async () => {
  const f = nativeFixture('openclaw');
  const connection = { close: vi.fn(async () => {}), capabilities: vi.fn(async () => ({ login: false, apiKey: true })), verifyKey: vi.fn(async () => {}) };
  const create = () => createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, openclawConnection: connection, hostControl: { available: true, run: vi.fn() } });
  const [missing] = await create(); expect(missing.apiKeyProviders).toEqual([]); expect(missing.install).toBe(true); expect(connection.capabilities).not.toHaveBeenCalled();
  f.row.installState = 'installed';
  const [installed] = await create(); expect(installed.apiKeyProviders).toEqual(['openai']); expect(installed.loginMethods).toEqual([]);
  expect(installed.verifyKey).toBe(connection.verifyKey);
});

it('advertises the wired Claude browser flow so Settings never falls back to Terminal', async () => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  const claudeBrowserLogin = vi.fn(async () => ({ cancel: vi.fn(), submitCode: vi.fn(async () => {}) }));
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() }, claudeBrowserLogin });
  expect(adapter!.loginMethods).toEqual(['browser', 'terminal']);
  await adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'browser', idempotencyKey: 'settings-browser' }, publish: vi.fn() });
  expect(claudeBrowserLogin).toHaveBeenCalledOnce();
  expect(f.terminal.createTab).not.toHaveBeenCalled();
});

it('keeps embedded device login unavailable while advertising owner Terminal login', async () => {
  const f = nativeFixture();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, hostControl: { available: false, run: vi.fn() } });
  expect(adapter!.loginMethods).toEqual(['terminal']);
  await expect(adapter!.start({ registerCleanup: () => {},  request: { harnessInstanceId: 'harness_codex', kind: 'login', method: 'device_code', idempotencyKey: 'no-rpc' }, publish: vi.fn() })).rejects.toThrow('unavailable');
  expect(f.store.mutate).not.toHaveBeenCalled();
  expect(f.terminal.createTab).not.toHaveBeenCalled();
});

describe('Claude native completion with independent execution readiness', () => {
  it.each(['selected', 'unrelated', 'unknown', 'failed', 'wrong-source', 'wrong-source-account'] as const)(
    'selects only the exact authenticated native account after Terminal exit: %s', async mode => {
      const f = nativeFixture('claude'); f.row.installState = 'installed';
      Object.assign(f.row, {enabled: false, selectedAccountId: 'owner_claude', accessSourceId: 'owner_anthropic_profile', route: {kind: 'fixed', providerId: 'anthropic', modelId: 'gpt-test'}});
      const current = await f.store.getSnapshot();
      Object.assign(current, {
        accounts: [{id: mode === 'unrelated' ? 'other_account' : 'owner_claude_profile', providerId: 'anthropic', authMethod: 'terminal', authState: mode === 'unknown' ? 'unknown' : mode === 'failed' ? 'failed' : 'authenticated', accessSourceId: mode === 'wrong-source' ? 'other_source' : 'owner_claude_profile'}],
        accessSources: [{id: 'owner_claude_profile', kind: 'provider_account', fundingKind: 'owner_account', providerId: 'anthropic', accountId: mode === 'wrong-source-account' ? 'other_account' : 'owner_claude_profile', eligibleModelIds: ['gpt-test'], readiness: {state: 'unknown'}}],
      });
      let connected = false;
      vi.mocked(f.store.getSnapshot).mockImplementation(async options => ({...current,
        accounts: current.accounts.map(account => ({...account,
          authState: connected && options?.includeNativeAccountMetadata ? account.authState : 'unknown',
        })),
      }));
      const [adapter] = await createNativeProviderWorkflowAdapters({store: f.store, terminal: f.terminal, hostControl: {available: false, run: vi.fn()}});
      const publish = vi.fn();
      await adapter!.start({ registerCleanup: () => {}, request: {harnessInstanceId: 'harness_claude', kind: 'login', method: 'terminal', idempotencyKey: 'exact-account-connect'}, publish });
      connected = true;
      f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
      if (mode === 'selected') {
        await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({state: 'succeeded', safeFailure: null}));
        expect(f.store.completeClaudeNativeLogin).toHaveBeenCalledWith(expect.objectContaining({harnessInstanceId: 'harness_claude', expectedRevision: current.revision}));
        expect(f.row.authState).toBe('unknown');
        expect(f.store.getSnapshot).toHaveBeenCalledWith({refresh: true, includeNativeAccountMetadata: true, includeNativeAccountUsage: false});
      } else {
        await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({state: 'failed', safeFailure: 'unavailable'}));
        expect(f.store.mutate).not.toHaveBeenCalledWith(expect.objectContaining({type: 'set_harness_enabled'}));
        expect(f.store.completeClaudeNativeLogin).not.toHaveBeenCalled();
      }
    },
  );
});

it.each(['native-account', 'local-marker-only', 'missing-profile', 'wrong-source', 'api-key', 'changed-model', 'read-only', 'replaced-harness', 'missing-completion'] as const)(
  'reconciles Claude consent only with an exact native authenticated account: %s', async mode => {
    const f = nativeFixture('claude');
    const complete = f.store.completeClaudeNativeLogin;
    if (mode === 'missing-completion') delete f.store.completeClaudeNativeLogin;
    Object.assign(f.row, { installState: 'installed', enabled: false, authState: 'unknown',
      route: { kind: 'fixed', providerId: 'anthropic', modelId: 'claude-sonnet-5' },
      ...(mode === 'local-marker-only' ? { localObservation: { state: 'present_unverified' } } : {}),
    });
    const snapshot = await f.store.getSnapshot();
    Object.assign(snapshot, {
      accounts: [{ id: 'owner_claude_profile', providerId: 'anthropic', accessSourceId: mode === 'wrong-source' ? 'owner_anthropic_key' : 'owner_claude_profile',
        authMethod: mode === 'api-key' ? 'api_key' : 'terminal', authState: ['missing-profile', 'local-marker-only'].includes(mode) ? 'unknown' : 'authenticated' }],
      accessSources: [{ id: 'owner_claude_profile', kind: 'provider_account', fundingKind: 'owner_account', providerId: 'anthropic', accountId: 'owner_claude_profile',
        eligibleModelIds: mode === 'changed-model' ? ['claude-opus-5'] : ['claude-sonnet-5'] }],
      ...(mode === 'read-only' ? { access: { mode: 'read_only' } } : {}),
    });
    let connected = false;
    vi.mocked(f.store.getSnapshot).mockImplementation(async () => ({ ...snapshot,
      accounts: snapshot.accounts.map(account => ({ ...account, authState: connected ? account.authState : 'unknown' })),
    }));
    const login = vi.fn(async ({ onSuccess }) => {
      connected = true;
      if (mode === 'replaced-harness') f.row.id = 'replacement';
      await onSuccess(); return { cancel: vi.fn(), submitCode: vi.fn(async () => {}) };
    });
    const principal = { userId: 'synthetic-owner', source: 'configured-container' as const };
    const provider = { id: 'claude', kind: 'claude', availability: 'available' } as never;
    const discover = vi.fn().mockResolvedValueOnce([{ value: 'claude-sonnet-5', displayName: 'Sonnet' }])
      .mockResolvedValue([{ value: 'claude-opus-5', displayName: 'Opus' }]);
    const models = createClaudeModelCatalogSource({ resolveContext: async () => ({ key: 'same-native-profile', retainOnRefresh: false, maxAgeMs: 5000, discover }) });
    await models(provider, principal);
    const onLoginSucceeded = vi.fn(() => models.invalidate(principal));
    const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, claudeBrowserLogin: login, onLoginSucceeded, hostControl: { available: false, run: vi.fn() } });
    if (mode === 'read-only') { expect(adapter).toBeUndefined(); return; }
    const pending = adapter!.start({ registerCleanup: () => {}, request: { harnessInstanceId: 'harness_claude', kind: 'login', method: 'browser', idempotencyKey: 'exact-claude-connect' }, publish: vi.fn() });
    if (mode !== 'native-account') {
      await expect(pending).rejects.toThrow('unavailable'); expect(f.store.mutate).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      expect(onLoginSucceeded).not.toHaveBeenCalled();
    } else {
      await expect(pending).resolves.toMatchObject({ cancel: expect.any(Function) });
      expect(f.store.completeClaudeNativeLogin).toHaveBeenCalledWith(expect.objectContaining({ harnessInstanceId: 'harness_claude', expectedRevision: 0 }));
      expect(f.store.mutate).not.toHaveBeenCalled();
      expect(f.store.getSnapshot).toHaveBeenCalledWith({ refresh: true, includeNativeAccountMetadata: true, includeNativeAccountUsage: false });
      expect(onLoginSucceeded).toHaveBeenCalledExactlyOnceWith("claude");
      const currentModels = (await models(provider, principal))?.models.map(model => model.id);
      expect(currentModels).toContain('claude-opus-5');
      expect(currentModels).not.toContain('claude-sonnet-5');
      expect(discover).toHaveBeenCalledTimes(2);
    }
    expect(f.terminal.createTab).not.toHaveBeenCalled();
  },
);

it('attempts every independent shutdown drain after one native cleanup rejects', async () => {
  const { closeNativeProviderWorkflowConnections } = await import('../../packages/gateway/src/ai-providers/provider-workflow-native.js');
  const completed: string[] = [];
  await closeNativeProviderWorkflowConnections([
    async () => { completed.push('engine'); throw new Error('unreaped'); },
    async () => { completed.push('opencode'); },
    async () => { completed.push('pi'); },
    async () => { completed.push('openclaw'); },
  ]);
  expect(completed).toEqual(['engine', 'opencode', 'pi', 'openclaw']);
});


it('starts independent coordinator drains before a pending engine drain settles', async () => {
  const { closeNativeProviderWorkflowConnections } = await import('../../packages/gateway/src/ai-providers/provider-workflow-native.js');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started: string[] = [];
  const closing = closeNativeProviderWorkflowConnections([
    async () => { started.push('engine'); await pending; },
    async () => { started.push('opencode'); },
    async () => { started.push('pi'); },
    async () => { started.push('openclaw'); },
  ]);
  try { await vi.waitFor(() => expect(started).toEqual(['engine', 'opencode', 'pi', 'openclaw'])); }
  finally { release(); await closing; }
});


it.each(['codex', 'claude'] as const)('fences %s installers across processes before launch and after an ambiguous launch', async kind => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createNativeProviderProfileGuard } = await import('../../packages/gateway/src/ai-providers/native-provider-profile-guard.js');
  const root = await mkdtemp(join(tmpdir(), 'installer-admission-'));
  const homePath = join(root, 'home'); await mkdir(homePath, { mode: 0o700 });
  const registry = { get: async () => { throw Object.assign(new Error('missing'), { code: 'session_not_found' }); }, observeAgentLiveness: async () => 'stopped' as const };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = nativeFixture(kind); f.row.installState = 'missing';
  vi.mocked(f.terminal.ensureWorkspace).mockImplementation(async () => { await gate; return { id: ref.workspaceId, scope: 'main', status: 'running', revision: 0,
    canonicalSize: { cols: 80, rows: 24 }, tabs: [], createdAt: '2026-10-04T00:00:00Z', updatedAt: '2026-10-04T00:00:00Z' }; });
  vi.mocked(f.terminal.createTab).mockRejectedValue(new Error('ambiguous launch'));
  vi.mocked(f.terminal.listWorkspaces).mockResolvedValue([]);
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    profileGuard: createNativeProviderProfileGuard({ homePath, registry }), hostControl: { available: false, run: vi.fn() } });
  let cleanup!: () => Promise<void>;
  const starting = adapter!.start({ registerCleanup: value => { cleanup = value; }, request: { harnessInstanceId: f.row.id, kind: 'install', idempotencyKey: 'installer-restart' }, publish: vi.fn() });
  const failed = expect(starting).rejects.toThrow('ambiguous launch');
  try {
    await vi.waitFor(() => expect(f.terminal.ensureWorkspace).toHaveBeenCalledOnce());
    expect(f.terminal.createTab).not.toHaveBeenCalled();
    const writer = vi.fn(async () => {});
    for (const action of ['key', 'logout']) {
      const restarted = createNativeProviderProfileGuard({ homePath, registry });
      await expect(restarted.run(kind, { kind: 'write' }, writer), action).rejects.toThrow('lifecycle_unavailable');
    }
    expect(writer).not.toHaveBeenCalled();
    release(); await failed;
    await expect(cleanup()).rejects.toThrow('unavailable');
    await expect(createNativeProviderProfileGuard({ homePath, registry }).acquire(kind, { kind: 'write' })).rejects.toThrow('lifecycle_unavailable');
  } finally {
    release(); await failed;
    await rm(root, { recursive: true, force: true });
  }
});

it('installs the verified Pi Settings version rather than an unverified latest release', async () => {
  const f = nativeFixture('pi');
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, genericWriter: { acquire: async () => async () => {} } as never, hostControl: { available: false, run: vi.fn() } });
  const running = await adapter!.start({ registerCleanup: () => {}, request: { harnessInstanceId: f.row.id, kind: 'install', idempotencyKey: 'verified-pi' }, publish: vi.fn() });
  expect(vi.mocked(f.terminal.createTab).mock.calls[0]![1].command).toEqual(['sh', '-lc', expect.stringContaining("'@earendil-works/pi-coding-agent@1.6.0'")]);
  await running.cancel();
});

it('advertises explicit fixed-provider key options from a qualified native saver', async () => {
  const f = nativeFixture('pi'); f.row.installState = 'installed';
  const connection = { capabilities: async () => ({ login: true, apiKey: true }), apiKeyProviders: async () => ['openai','anthropic','openrouter'], verifyKey: vi.fn(), start: vi.fn(), close: vi.fn() };
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, piConnection: connection as never, hostControl: { available: false, run: vi.fn() } });
  expect(adapter!.apiKeyProviders).toEqual(['openai', 'anthropic', 'openrouter']);
  expect(adapter!.connectionOptions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'anthropic_api_key', providerId: 'anthropic', authKind: 'api_key', availability: 'available' }),
    expect.objectContaining({ id: 'openrouter_api_key', providerId: 'openrouter', authKind: 'api_key', availability: 'available' }),
  ]));
  expect(adapter!.connectionOptions!.filter(option => option.authKind === 'subscription' && option.availability === 'available')).toHaveLength(0);
});


it.each(['pi', 'opencode', 'hermes', 'openclaw'] as const)('shares %s install and key admission across restart and exact cleanup', async kind => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { createGenericNativeWriter } = await import('../../packages/gateway/src/ai-providers/generic-native-writer.js');
  const root = await mkdtemp(join(tmpdir(), 'generic-installer-')); const home = join(root, 'home'); await mkdir(home, { mode: 0o700 });
  const f = nativeFixture(kind); const writer = createGenericNativeWriter(home);
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, genericWriter: writer,
    hostControl: { available: true, run: vi.fn() } });
  let cleanup!: () => Promise<void>;
  const running = await adapter!.start({ registerCleanup: value => { cleanup = value; }, request: { harnessInstanceId: f.row.id,
    kind: 'install', idempotencyKey: 'generic-install' }, publish: vi.fn() });
  try {
    const save = vi.fn(); await expect(createGenericNativeWriter(home).run(kind, save)).rejects.toThrow();
    const [restarted] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
      genericWriter: createGenericNativeWriter(home), hostControl: { available: true, run: vi.fn() } });
    await expect(restarted!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id,
      kind: 'uninstall', idempotencyKey: 'conflicting-uninstall' }, publish: vi.fn() })).rejects.toThrow();
    expect(f.terminal.createTab).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
    vi.mocked(f.terminal.terminateTab).mockRejectedValueOnce(new Error('unproven cleanup'));
    await expect(cleanup()).rejects.toThrow();
    await expect(createGenericNativeWriter(home).run(kind, save)).rejects.toThrow();
    await running.cancel();
    await expect(createGenericNativeWriter(home).run(kind, async () => 'safe next')).resolves.toBe('safe next');
  } finally { await running.cancel(); await rm(root, { recursive: true, force: true }); }
});

it('retains generic install admission after a lost launch reply and releases prelaunch refusal', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { createGenericNativeWriter } = await import('../../packages/gateway/src/ai-providers/generic-native-writer.js');
  const root = await mkdtemp(join(tmpdir(), 'generic-uncertain-installer-')); const home = join(root, 'home'); await mkdir(home, { mode: 0o700 });
  const f = nativeFixture('pi'), writer = createGenericNativeWriter(home);
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, genericWriter: writer,
    hostControl: { available: false, run: vi.fn() } });
  const start = () => adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id,
    kind: 'install', idempotencyKey: 'generic-uncertain' }, publish: vi.fn() });
  try {
    vi.mocked(f.terminal.ensureWorkspace).mockRejectedValueOnce(new Error('prelaunch'));
    await expect(start()).rejects.toThrow('prelaunch');
    await expect(createGenericNativeWriter(home).run('pi', async () => 'safe')).resolves.toBe('safe');
    vi.mocked(f.terminal.createTab).mockRejectedValueOnce(new Error('lost launch reply'));
    vi.mocked(f.terminal.listWorkspaces).mockResolvedValue([]);
    await expect(start()).rejects.toThrow('lost launch reply');
    await expect(createGenericNativeWriter(home).run('pi', vi.fn())).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('keeps a generic host installer fenced when lost-reply cgroup cleanup fails', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { createGenericNativeWriter } = await import('../../packages/gateway/src/ai-providers/generic-native-writer.js');
  const root = await mkdtemp(join(tmpdir(), 'generic-host-installer-')); const home = join(root, 'home'); await mkdir(home, { mode: 0o700 });
  const f = nativeFixture('hermes'), writer = createGenericNativeWriter(home);
  const run = vi.fn().mockRejectedValue(new Error('cgroup still active'));
  vi.mocked(f.terminal.createTab).mockImplementationOnce(async (_workspace, input) => {
    vi.mocked(f.terminal.listWorkspaces).mockResolvedValue([{ tabs: [{ ...ref, id: ref.tabId, name: input.name }] }] as never);
    throw new Error('lost host launch reply');
  });
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, genericWriter: writer,
    hostControl: { available: true, run } });
  let cleanup!: () => Promise<void>;
  try {
    await expect(adapter!.start({ registerCleanup: value => { cleanup = value; }, request: { harnessInstanceId: f.row.id,
      kind: 'install', idempotencyKey: 'host-uncertain' }, publish: vi.fn() })).rejects.toThrow('lost host launch reply');
    expect(run).toHaveBeenCalledTimes(2); expect(f.terminal.terminateTab).toHaveBeenCalledOnce();
    await expect(createGenericNativeWriter(home).run('hermes', vi.fn())).rejects.toThrow();
    await expect(cleanup()).rejects.toThrow();
    run.mockResolvedValue(undefined); await cleanup();
    await expect(createGenericNativeWriter(home).run('hermes', async () => 'drained')).resolves.toBe('drained');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['pi', 'opencode', 'hermes', 'openclaw'] as const)('fails closed for %s installation without a durable writer dependency', async kind => {
  const f = nativeFixture(kind);
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    hostControl: { available: true, run: vi.fn() } });
  await expect(adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id,
    kind: 'install', idempotencyKey: 'missing-writer' }, publish: vi.fn() })).rejects.toThrow('unavailable');
  expect(f.terminal.ensureWorkspace).not.toHaveBeenCalled(); expect(f.terminal.createTab).not.toHaveBeenCalled();
});


it('advertises only official native Terminal Codex subscription alongside keys', async () => {
  const snapshot = { revision: 0, access: { mode: 'writable' }, harnessCatalog: [], harnesses: [{ id: 'harness_codex', harness: 'codex', displayName: 'Codex', installState: 'installed', loginMethods: ['terminal'], route: {kind: 'fixed', providerId: 'openai', modelId: 'gpt-test'} }] };
  const adapters = await createNativeProviderWorkflowAdapters({ store: { getSnapshot: async () => snapshot, mutate: vi.fn() } as never, terminal: {} as never });
  expect(adapters[0]?.loginMethods).toEqual(['terminal']);
  expect(adapters[0]?.connectionOptions).toContainEqual({ id: 'openai_terminal', providerId: 'openai', authKind: 'subscription', method: 'terminal', billingKind: 'subscription', executionKind: 'native', availability: 'available' });
});


it('completes Codex Terminal consent only through the exact private native completion', async () => {
  const f = nativeFixture();
  f.store.completeCodexNativeLogin = vi.fn(async () => ({ kind: 'snapshot', snapshot: await f.store.getSnapshot() }));
  const onLoginSucceeded = vi.fn();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, onLoginSucceeded });
  const publish = vi.fn();
  await adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id, kind: 'login', method: 'terminal', idempotencyKey: 'codex-consent' }, publish });
  f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
  await vi.waitFor(() => expect(f.store.completeCodexNativeLogin).toHaveBeenCalledWith(expect.objectContaining({ harnessInstanceId: f.row.id, expectedRevision: 0 })));
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'succeeded', safeFailure: null }));
  expect(onLoginSucceeded).toHaveBeenCalledExactlyOnceWith("codex");
  expect(vi.mocked(f.store.completeCodexNativeLogin).mock.invocationCallOrder[0]).toBeLessThan(onLoginSucceeded.mock.invocationCallOrder[0]!);
  expect(onLoginSucceeded.mock.invocationCallOrder[0]).toBeLessThan(publish.mock.invocationCallOrder.at(-1)!);
  expect(f.store.mutate).toHaveBeenCalledTimes(1);
  expect(f.store.mutate).toHaveBeenCalledWith(expect.objectContaining({ type: 'start_login', method: 'terminal' }));
});

it('logs only the typed store failure for a Codex Terminal exit zero with failed binding', async () => {
  const f = nativeFixture();
  const error = new ProviderSettingsStoreError('invalid_route', 400);
  error.message = 'private-account-detail';
  f.store.completeCodexNativeLogin = vi.fn().mockRejectedValue(error);
  const onLoginSucceeded = vi.fn();
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, onLoginSucceeded });
  const publish = vi.fn();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id, kind: 'login', method: 'terminal', idempotencyKey: 'codex-bind-failure' }, publish });
    f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'failed', safeFailure: 'unavailable' }));
    expect(onLoginSucceeded).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[provider-workflow] Completion probe failed:', 'ProviderSettingsStoreError', 'invalid_route');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(error.message);
  } finally {
    warn.mockRestore();
  }
});

it.each(['off', 'source'] as const)('does not complete foreground native login after intervening %s intent', async mode => {
  const f = nativeFixture();
  const snapshot = await f.store.getSnapshot();
  f.store.completeCodexNativeLogin = vi.fn(async () => ({ kind: 'snapshot', snapshot }));
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal });
  const publish = vi.fn();
  await adapter!.start({ registerCleanup: vi.fn(), request: { harnessInstanceId: f.row.id, kind: 'login', method: 'terminal', idempotencyKey: `inflight-${mode}` }, publish });
  snapshot.revision += 1;
  Object.assign(f.row, mode === 'off' ? { enabled: false, configuredEnabled: false } : { accessSourceId: 'owner_openai_key' });
  f.observer().onFrame({ type: 'exit', revision: 1, exitCode: 0, terminalRef: ref });
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: 'failed', safeFailure: 'unavailable' }));
  expect(f.store.completeCodexNativeLogin).not.toHaveBeenCalled();
});

it('keeps Main Claude Terminal admission independent of Codex command-result support', async () => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  delete (f.terminal as Partial<TerminalRuntimeSocketClient>).getCommandResult;
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    hostControl: { available: false, run: vi.fn() } });
  const running = await adapter!.start({ request: { harnessInstanceId: f.row.id,
    kind: 'login', method: 'terminal', idempotencyKey: 'main-claude-admission' },
    publish: vi.fn(), registerCleanup: vi.fn() });
  expect(running.terminalSessionId).toBe(`${ref.workspaceId}:${ref.tabId}`);
  await running.cancel();
});

it('preserves Main read-only suppression of Claude workflow adapters', async () => {
  const f = nativeFixture('claude'); f.row.installState = 'installed';
  Object.assign((await f.store.getSnapshot()).access, { mode: 'read_only' });
  const claudeBrowserLogin = vi.fn();
  const adapters = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal,
    hostControl: { available: false, run: vi.fn() }, claudeBrowserLogin });
  expect(adapters).toEqual([]);
  expect(claudeBrowserLogin).not.toHaveBeenCalled();
});

it.each(['trusted', 'unsupported'] as const)('connects a verified Claude key only through trusted key completion: %s', async mode => {
  const row = { id: 'harness_claude_code', harness: 'claude', displayName: 'Claude', installState: 'installed', authState: 'unknown', loginMethods: [], selectedAccountId: null,
    route: { kind: 'fixed', providerId: 'anthropic', modelId: 'claude-sonnet-5' } };
  const snapshot = { revision: 3, access: { mode: 'writable' }, harnesses: [row], harnessCatalog: [],
    accessSources: [{ id: 'owner_anthropic_key', providerId: 'anthropic', eligibleModelIds: ['claude-sonnet-5'] }] };
  const completeClaudeKeyConnection = vi.fn(async () => ({ kind: 'snapshot', snapshot }));
  const store = { getSnapshot: vi.fn(async () => snapshot), mutate: vi.fn(), ...(mode === 'trusted' ? { completeClaudeKeyConnection } : {}) } as unknown as ProviderSettingsStoreWriter;
  const save = vi.fn(async () => {});
  const [adapter] = await createNativeProviderWorkflowAdapters({ store, terminal: nativeFixture('claude').terminal, verifyKeys: { claude: save } });
  const connect = adapter!.verifyKey!({ harnessInstanceId: row.id, providerId: 'anthropic', apiKey: 'sk-ant-api03-synthetic' });
  if (mode === 'unsupported') await expect(connect).rejects.toMatchObject({ code: 'unavailable' });
  else {
    await connect;
    expect(completeClaudeKeyConnection).toHaveBeenCalledWith(expect.objectContaining({ harnessInstanceId: row.id, expectedRevision: 3 }));
  }
  expect(save).toHaveBeenCalledOnce();
  expect(store.mutate).not.toHaveBeenCalled();
});

it.each(['wrong-harness', 'wrong-billing', 'wrong-execution'] as const)('keeps the native Codex login guard before side effects: %s', async mode => {
  const f = nativeFixture();
  Object.assign(f.row, { route: { kind: 'fixed', providerId: 'openai', modelId: 'gpt-test' } });
  f.store.completeCodexNativeLogin = vi.fn(async () => ({ kind: 'snapshot', snapshot: await f.store.getSnapshot() }));
  const [adapter] = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal });
  const operation = adapter!.start({ request: { harnessInstanceId: mode === 'wrong-harness' ? 'harness_claude' : f.row.id,
    kind: 'login', method: 'terminal', idempotencyKey: `codex-guard-${mode}` },
    connectionOption: { id: 'openai_terminal', providerId: 'openai', authKind: 'subscription', method: 'terminal',
      billingKind: mode === 'wrong-billing' ? 'api_key' : 'subscription',
      executionKind: mode === 'wrong-execution' ? 'gateway' as never : 'native', availability: 'available' },
    publish: vi.fn(), registerCleanup: vi.fn() });
  try {
    await expect(operation).rejects.toThrow('unavailable');
    expect(f.store.mutate).not.toHaveBeenCalled();
    expect(f.store.completeCodexNativeLogin).not.toHaveBeenCalled();
    expect(f.store.completeClaudeNativeLogin).not.toHaveBeenCalled();
    expect(f.terminal.createTab).not.toHaveBeenCalled();
  } finally { const running = await operation.catch(() => undefined); await running?.cancel(); }
});
