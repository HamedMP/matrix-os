import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatRunRouteRegistry, type ChatRunRouteInput } from '../../packages/gateway/src/google-data/runtime/chat-run-routes.js';
import { createGmailChatProcessingGate } from '../../packages/gateway/src/google-data/runtime/chat-gmail-gate.js';
import { GoogleCollectionClientError } from '../../packages/gateway/src/google-data/runtime/collection-client.js';
import type { GoogleProcessingClaim } from '../../packages/gateway/src/google-data/runtime/envelope.js';

const ownerId = 'user_owner';
const account = '123e4567-e89b-42d3-a456-426614174000';
const generation = '523e4567-e89b-42d3-a456-426614174000';
const identity = { endpoint: 'https://api.anthropic.com/v1/messages?beta=true', api: 'anthropic-messages' as const, modelId: 'claude-opus-4-5',
  harnessVersion: 'claude-code-2.1.0', harnessId: 'claude-code-cli', credential: { kind: 'subscription' as const, fingerprint: 'a'.repeat(64), generation } };
const claim = (runId: string): GoogleProcessingClaim => ({ ownerId, googleAccountId: account, runId, runtimeHandle: `runtime_${'b'.repeat(32)}`,
  executionGeneration: '1', profileId: '623e4567-e89b-42d3-a456-426614174000', profileRevision: 1, consentId: '723e4567-e89b-42d3-a456-426614174000',
  consentRevision: 1, purposeId: 'mail-assistance', routeDigest: 'c'.repeat(64), policyExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
  collectionExpiresAt: new Date(Date.now() + 3600_000).toISOString() });

function fixture(options: { consentWaitMs?: number; maxRuns?: number } = {}) {
  const routes = createChatRunRouteRegistry({ maxRuns: options.maxRuns ?? 4 });
  const requestConsent = vi.fn<ChatRunRouteInput['requestConsent']>(async () => ({ platformApprovalProof: 'proof' }));
  const reattest = vi.fn<NonNullable<ChatRunRouteInput['reattest']>>(async () => structuredClone(identity));
  const lifetime = new AbortController();
  const register = (runId = 'run_one', overrides: Partial<ChatRunRouteInput> = {}) => routes.register({ ownerId, chatId: 'chat_one', runId,
    accessSourceId: 'owner_claude_profile', identity, routeLabel: 'Claude Opus 4.5 · Claude subscription', requestConsent, reattest, ...overrides }, lifetime.signal);
  // Stands in for the real collection client: it calls requestConsent only when consent is missing.
  let consentRecorded = false;
  const prepareCollection = vi.fn(async (binding: { runId: string }, _account: string, signal: AbortSignal,
    consent: ChatRunRouteInput['requestConsent']) => {
    if (!consentRecorded) {
      const accepted = await consent({ disclosure: {} as never, expiresAt: 'x', actionDigest: 'd'.repeat(64) }, signal);
      if (accepted === false) throw new GoogleCollectionClientError('consent_declined');
      consentRecorded = true;
    }
    return claim(binding.runId);
  });
  const eligibleRoutes = vi.fn(async () => [{ instanceId: 'matrix_pi_anthropic_api', label: 'Matrix AI · your Anthropic API key' }]);
  const recordTranscript = vi.fn(async () => undefined);
  const gate = createGmailChatProcessingGate({ routes, prepareCollection, eligibleRoutes, recordTranscript, consentWaitMs: options.consentWaitMs ?? 1000 });
  const prepare = (runId = 'run_one', signal = new AbortController().signal) => gate.prepare({ ownerId, runId, googleAccountId: account, actionId: 'search', signal });
  return { routes, gate, prepare, register, requestConsent, reattest, prepareCollection, eligibleRoutes, lifetime, recordTranscript, setConsent: (v: boolean) => { consentRecorded = v; } };
}
afterEach(() => vi.useRealTimers());

describe('shared Gmail chat processing gate', () => {
  it('denies a run that never registered its route, without asking the owner', async () => {
    const f = fixture();
    expect(await f.prepare()).toMatchObject({ status: 'route_not_eligible' });
    expect(f.prepareCollection).not.toHaveBeenCalled();
  });

  it('asks for owner consent once, then authorizes the exact registered route', async () => {
    const f = fixture(); f.register();
    const result = await f.prepare();
    expect(result).toMatchObject({ status: 'authorized', claim: { runId: 'run_one', googleAccountId: account } });
    expect(f.requestConsent).toHaveBeenCalledOnce();
    expect(f.prepareCollection.mock.calls[0]![0]).toMatchObject({ ownerId, chatId: 'chat_one', runId: 'run_one',
      accessSourceId: 'owner_claude_profile', route: { api: 'anthropic-messages', modelId: 'claude-opus-4-5' } });
    expect(await f.prepare()).toMatchObject({ status: 'authorized' });
    expect(f.requestConsent).toHaveBeenCalledOnce();
  });

  it('returns consent_pending while the owner decides and never prompts twice for the same account', async () => {
    const f = fixture({ consentWaitMs: 20 }); f.register();
    let approve!: () => void;
    f.requestConsent.mockImplementationOnce(() => new Promise(resolve => { approve = () => resolve({ platformApprovalProof: 'proof' }); }));
    expect(await f.prepare()).toEqual({ status: 'consent_pending' });
    expect(await f.prepare()).toEqual({ status: 'consent_pending' });
    expect(f.requestConsent).toHaveBeenCalledOnce();
    approve(); await vi.waitFor(() => expect(f.prepareCollection).toHaveBeenCalledOnce());
    await new Promise(resolve => setImmediate(resolve));
    expect(await f.prepare()).toMatchObject({ status: 'authorized' });
    expect(f.requestConsent).toHaveBeenCalledOnce();
  });

  it('remembers a decline for the run and sends nothing', async () => {
    const f = fixture(); f.register(); f.requestConsent.mockResolvedValue(false);
    expect(await f.prepare()).toEqual({ status: 'consent_declined' });
    expect(await f.prepare()).toEqual({ status: 'consent_declined' });
    expect(f.requestConsent).toHaveBeenCalledOnce();
  });

  it('explains an unapproved route and offers eligible alternatives without switching', async () => {
    const f = fixture(); f.register();
    f.prepareCollection.mockRejectedValueOnce(new GoogleCollectionClientError('route_not_approved'));
    expect(await f.prepare()).toEqual({ status: 'route_not_eligible', routeLabel: 'Claude Opus 4.5 · Claude subscription',
      alternatives: [{ instanceId: 'matrix_pi_anthropic_api', label: 'Matrix AI · your Anthropic API key' }] });
    expect(f.requestConsent).not.toHaveBeenCalled();
  });

  it('keeps platform failures retryable and distinct from eligibility', async () => {
    const f = fixture(); f.register();
    f.prepareCollection.mockRejectedValueOnce(new GoogleCollectionClientError());
    expect(await f.prepare()).toEqual({ status: 'unavailable' });
    f.prepareCollection.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await f.prepare()).toEqual({ status: 'unavailable' });
  });

  it('isolates runs: another run of the same chat has its own route and decision', async () => {
    const f = fixture(); f.register('run_one'); f.register('run_two', { identity: { ...identity, modelId: 'claude-sonnet-4-5' } });
    f.requestConsent.mockResolvedValueOnce(false);
    expect(await f.prepare('run_one')).toEqual({ status: 'consent_declined' });
    expect(await f.prepare('run_two')).toMatchObject({ status: 'authorized', claim: { runId: 'run_two' } });
    expect(f.prepareCollection.mock.calls.at(-1)![0]).toMatchObject({ route: { modelId: 'claude-sonnet-4-5' } });
  });

  it('refuses a run owned by someone else', async () => {
    const f = fixture(); f.register();
    const result = await f.gate.prepare({ ownerId: 'user_other', runId: 'run_one', googleAccountId: account, actionId: 'search', signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 'route_not_eligible' });
  });

  it('drops routes when the run ends or is unregistered, cancelling a pending prompt', async () => {
    const f = fixture({ consentWaitMs: 10 }); const unregister = f.register();
    let seen: AbortSignal | undefined;
    f.requestConsent.mockImplementationOnce((_notice, signal) => new Promise((_resolve, reject) => { seen = signal; signal.addEventListener('abort', () => reject(new Error('cancelled'))); }));
    expect(await f.prepare()).toEqual({ status: 'consent_pending' });
    unregister();
    expect(seen?.aborted).toBe(true);
    expect(await f.prepare()).toMatchObject({ status: 'route_not_eligible' });
    f.register('run_three'); f.lifetime.abort();
    expect(await f.prepare('run_three')).toMatchObject({ status: 'route_not_eligible' });
  });

  it('bounds registered runs and evicts the oldest', () => {
    const f = fixture({ maxRuns: 2 });
    f.register('run_a'); f.register('run_b'); f.register('run_c');
    expect(f.routes.lookup(ownerId, 'run_a')).toBeNull();
    expect(f.routes.lookup(ownerId, 'run_c')).not.toBeNull();
  });

  it('denies collection when re-attested launch facts change', async () => {
    const f = fixture(); f.register();
    const entry = f.routes.lookup(ownerId, 'run_one')!;
    expect(await f.routes.resolveIdentity(entry.binding, new AbortController().signal)).toEqual(identity);
    f.reattest.mockResolvedValueOnce({ ...identity, modelId: 'claude-haiku-4-5' });
    expect(await f.routes.resolveIdentity(entry.binding, new AbortController().signal)).toBeNull();
    expect(f.routes.lookupRun(entry.binding)).toEqual(entry.binding);
    expect(f.routes.inferenceSignal(entry.binding)?.aborted).toBe(false);
  });

  it('rejects malformed registrations', () => {
    const f = fixture();
    expect(() => f.register('not-a-run')).toThrow();
    expect(() => f.register('run_x', { identity: { ...identity, harnessId: 'scope-runtime:anthropic-messages' } })).toThrow();
    expect(() => f.register('run_y', { routeLabel: 'x'.repeat(200) })).toThrow();
  });
});

describe('harness transcript retention coverage', () => {
  it('keeps a harness without transcript purge ineligible and says why, without prompting', async () => {
    const routes = createChatRunRouteRegistry();
    const requestConsent = vi.fn(async () => ({ platformApprovalProof: 'proof' }));
    routes.register({ ownerId, chatId: 'chat_one', runId: 'run_one', instanceId: 'claude_code_default', accessSourceId: 'owner_claude_profile',
      identity, routeLabel: 'Claude Code · Claude subscription', requestConsent }, new AbortController().signal);
    const prepareCollection = vi.fn();
    const gate = createGmailChatProcessingGate({ routes, prepareCollection, retentionCovered: harnessId => harnessId === 'codex-cli',
      eligibleRoutes: async () => [{ instanceId: 'claude_code_default', label: 'Claude Code' }, { instanceId: 'matrix_pi_default', label: 'Matrix AI' }] });
    expect(await gate.prepare({ ownerId, runId: 'run_one', googleAccountId: account, actionId: 'search', signal: new AbortController().signal }))
      .toEqual({ status: 'route_not_eligible', routeLabel: 'Claude Code · Claude subscription', reason: 'retention_unsupported',
        alternatives: [{ instanceId: 'matrix_pi_default', label: 'Matrix AI' }] });
    expect(prepareCollection).not.toHaveBeenCalled(); expect(requestConsent).not.toHaveBeenCalled();
  });
});

describe('late-bound Gmail chat runtime', () => {
  it('refuses before the Google broker binds, then uses the bound collection and coverage', async () => {
    const { createGmailChatRuntime, gmailChatAlternatives } = await import('../../packages/gateway/src/google-data/runtime/chat-gmail-runtime.js');
    const runtime = createGmailChatRuntime();
    const requestConsent = vi.fn(async () => true);
    runtime.routes.register({ ownerId, chatId: 'chat_one', runId: 'run_one', accessSourceId: 'owner_claude_profile', identity,
      routeLabel: 'Claude Code', requestConsent }, new AbortController().signal);
    const ask = () => runtime.proxy.gate.prepare({ ownerId, runId: 'run_one', googleAccountId: account, actionId: 'search', signal: new AbortController().signal });
    expect(runtime.proxy.processingEnabled(ownerId)).toBe(false);
    expect(await ask()).toMatchObject({ status: 'route_not_eligible', reason: 'retention_unsupported' });
    runtime.bindContexts(async () => null);
    const prepareCollection = vi.fn(async (binding: { runId: string }) => claim(binding.runId));
    const recordTranscript = vi.fn(async () => undefined);
    runtime.bind({ prepareCollection, disclosures: async () => [], processingEnabled: owner => owner === ownerId, transcriptCoverage: new Set(['claude-code-cli']), recordTranscript });
    expect(runtime.proxy.processingEnabled(ownerId)).toBe(true);
    expect(await ask()).toMatchObject({ status: 'authorized' });
    expect(recordTranscript).toHaveBeenCalledWith(expect.objectContaining({ harnessId: 'claude-code-cli', chatId: 'chat_one' }));
    runtime.close();
    expect(await ask()).toMatchObject({ status: 'route_not_eligible' });
    expect(gmailChatAlternatives([{ connectionType: 'byo', harnessId: 'scope-runtime:anthropic-messages' }, { connectionType: 'managed' },
      { connectionType: 'subscription', harnessId: 'claude-code-cli' }, { connectionType: 'managed' }]).map(item => item.instanceId))
      .toEqual(['matrix_pi_default', 'matrix_pi_anthropic_api', 'claude_code_default']);
  });
});

describe('harness transcript retention before release', () => {
  it('records the transcript copy before authorizing, and refuses when it cannot', async () => {
    const f = fixture(); f.register();
    expect(await f.prepare()).toMatchObject({ status: 'authorized' });
    expect(f.recordTranscript).toHaveBeenCalledWith(expect.objectContaining({ harnessId: 'claude-code-cli', chatId: 'chat_one',
      claim: expect.objectContaining({ runId: 'run_one' }) }));
    f.recordTranscript.mockRejectedValueOnce(new Error('registry full'));
    expect(await f.prepare()).toEqual({ status: 'unavailable' });
  });
  it('withholds authorization when the harness cannot record its session before release', async () => {
    const f = fixture(); const beforeRelease = vi.fn(async () => { throw new Error('no session'); });
    f.register('run_one', { beforeRelease });
    expect(await f.prepare()).toEqual({ status: 'unavailable' });
    expect(beforeRelease).toHaveBeenCalledOnce();
  });
});

describe('Gmail chat continuation admission', () => {
  async function runtime(sources: Array<{ googleAccountId: string; purposeId: string; state?: 'active' | 'purging' }>, availability: 'available' | 'purging' | 'deleted' = 'available') {
    const { createGmailChatRuntime } = await import('../../packages/gateway/src/google-data/runtime/chat-gmail-runtime.js');
    const value = createGmailChatRuntime();
    const prepareCollection = vi.fn(async (binding: { runId: string }, _account: string, _signal: AbortSignal, consent: (n: never, s: AbortSignal) => Promise<unknown>) => {
      expect(await consent({} as never, new AbortController().signal)).toBe(false); return claim(binding.runId);
    });
    const recordTranscript = vi.fn(async () => undefined);
    value.bind({ prepareCollection: prepareCollection as never, disclosures: async () => [], processingEnabled: () => true, transcriptCoverage: new Set(['claude-code-cli']),
      recordTranscript });
    value.bindContexts(async () => ({ ownerId, chatId: 'chat_one', revision: 1, retentionDeadline: 'x', availability,
        sources: sources.map(source => ({ originId: 'o', consentId: 'c', profileId: 'p', profileRevision: 1, expiresAt: 'x', state: 'active' as const, ...source })) }));
    value.routes.register({ ownerId, chatId: 'chat_one', runId: 'run_one', accessSourceId: 'owner_claude_profile', identity, routeLabel: 'Claude Code',
      requestConsent: async () => true }, new AbortController().signal);
    return { value, prepareCollection, recordTranscript };
  }
  const signal = new AbortController().signal;
  it('reports chat state and re-authorizes each saved account without prompting', async () => {
    const f = await runtime([{ googleAccountId: account, purposeId: 'mail-assistance' }, { googleAccountId: account, purposeId: 'mail-assistance' }]);
    expect(await f.value.continuationState(ownerId, 'chat_one', signal)).toBe('gmail');
    expect(await f.value.admitContinuation({ ownerId, runId: 'run_one', signal })).toHaveLength(1);
    expect(f.prepareCollection).toHaveBeenCalledOnce();
    expect(f.recordTranscript).toHaveBeenCalledWith(expect.objectContaining({ harnessId: 'claude-code-cli', chatId: 'chat_one' }));
  });
  it('reports unavailable when the owner chat database is not bound', async () => {
    const { createGmailChatRuntime } = await import('../../packages/gateway/src/google-data/runtime/chat-gmail-runtime.js');
    expect(await createGmailChatRuntime().continuationState(ownerId, 'chat_one', signal)).toBe('unavailable');
  });
  it('treats purged context as ordinary and purging context as unavailable', async () => {
    expect(await (await runtime([], 'deleted')).value.continuationState(ownerId, 'chat_one', signal)).toBe('ordinary');
    expect(await (await runtime([{ googleAccountId: account, purposeId: 'mail-assistance' }], 'purging')).value.continuationState(ownerId, 'chat_one', signal)).toBe('unavailable');
  });
  it('denies other purposes and unregistered runs', async () => {
    await expect((await runtime([{ googleAccountId: account, purposeId: 'archiving' }])).value.admitContinuation({ ownerId, runId: 'run_one', signal })).rejects.toThrow();
    await expect((await runtime([{ googleAccountId: account, purposeId: 'mail-assistance' }])).value.admitContinuation({ ownerId, runId: 'run_other', signal })).rejects.toThrow();
  });
});
