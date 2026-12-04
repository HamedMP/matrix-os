import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_GMAIL_HARNESS_ID, createClaudeGmailRunRoute, observeClaudeGmailRoute } from '../../packages/gateway/src/chat/claude-gmail-route.js';
import { createChatGmailConsentPrompter } from '../../packages/gateway/src/chat/chat-gmail-consent.js';
import { createChatRunRouteRegistry } from '../../packages/gateway/src/google-data/runtime/chat-run-routes.js';

const accountUuid = '423e4567-e89b-42d3-a456-426614174000';
const generation = '523e4567-e89b-42d3-a456-426614174000';
const roots: string[] = [];
async function home(options: { profile?: unknown; key?: { apiKey: string; credentialGeneration?: string } } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'claude-gmail-')); roots.push(root);
  if (options.profile !== undefined) await writeFile(join(root, '.claude.json'), JSON.stringify(options.profile));
  if (options.key) {
    await mkdir(join(root, 'system/ai-providers'), { recursive: true });
    await writeFile(join(root, 'system/ai-providers/anthropic-key.json'), JSON.stringify({ version: 1, ...options.key }), { mode: 0o600 });
  }
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.restoreAllMocks(); });
const disclosure = { profileId: '623e4567-e89b-42d3-a456-426614174000', profileRevision: 1, googleAccountId: '123e4567-e89b-42d3-a456-426614174000',
  evidenceRevision: 1, disclosureRevision: 1, retentionRevision: 1, purposeId: 'mail-assistance', purpose: 'Help with your email',
  recipients: [{ recipientId: 'anthropic', name: 'Anthropic', role: 'inference processor' }], dataKinds: ['gmail-metadata', 'gmail-content'] as const,
  retention: { revision: 1, policyId: 'reviewed', mode: 'duration' as const, maxAgeSeconds: 86400 }, expiresAt: '2027-01-01T00:00:00.000Z' };
const notice = { disclosure: { ...disclosure, dataKinds: [...disclosure.dataKinds] }, expiresAt: '2026-12-31T00:00:00.000Z', actionDigest: 'd'.repeat(64), accountLabel: 'Work' };

describe('Claude Code Gmail route observation', () => {
  it('binds a Claude subscription to the stable account UUID, never a token', async () => {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } } });
    const route = await observeClaudeGmailRoute({ homePath, env: { HOME: homePath }, modelId: 'claude-opus-4-5-20251101', harnessVersion: '2.1.334' });
    expect(route).toEqual({ accessSourceId: 'owner_claude_profile', routeLabel: 'Claude Code (claude-opus-4-5-20251101) · Claude subscription',
      identity: { endpoint: 'https://api.anthropic.com/v1/messages?beta=true', api: 'anthropic-messages', modelId: 'claude-opus-4-5-20251101',
        harnessVersion: 'claude-code-2.1.334', harnessId: CLAUDE_GMAIL_HARNESS_ID,
        credential: { kind: 'subscription', fingerprint: createHash('sha256').update(accountUuid).digest('hex'), generation: accountUuid } } });
  });

  it.each(['2.1.317', '2.1.334'])('records the observed CLI build %s in the route identity', async version => {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } } });
    const route = await observeClaudeGmailRoute({ homePath, env: { HOME: homePath }, modelId: 'claude-opus-4-5-20251101', harnessVersion: version });
    expect(route?.identity.harnessVersion).toBe(`claude-code-${version}`);
  });

  it('binds the owner Anthropic key route to its stored generation', async () => {
    const homePath = await home({ key: { apiKey: 'synthetic-owner-key', credentialGeneration: generation } });
    const route = await observeClaudeGmailRoute({ homePath, env: { ANTHROPIC_API_KEY: 'synthetic-owner-key' }, modelId: 'claude-sonnet-4-5', harnessVersion: '2.1.334' });
    expect(route).toMatchObject({ accessSourceId: 'owner_anthropic_key', identity: { credential: { kind: 'api_key', generation,
      fingerprint: createHash('sha256').update('synthetic-owner-key').digest('hex') } } });
    expect(JSON.stringify(route)).not.toContain('synthetic-owner-key');
  });

  it.each([
    ['an unprobed CLI', { harnessVersion: undefined }],
    ['a CLI below the reviewed floor', { harnessVersion: '2.1.316' }],
    ['a CLI outside the reviewed family', { harnessVersion: '2.2.0' }],
    ['a malformed CLI version', { harnessVersion: '2.1.334 (Claude Code)' }],
    ['a custom endpoint', { env: { ANTHROPIC_BASE_URL: 'https://relay.example.invalid' } }],
    ['a relay auth token', { env: { ANTHROPIC_AUTH_TOKEN: 'relay-token' } }],
    ['an unpinned model', { modelId: undefined }],
    ['a key that is not the owner key', { env: { ANTHROPIC_API_KEY: 'other-key' } }],
  ])('yields no route for %s', async (_name, overrides) => {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } }, key: { apiKey: 'synthetic-owner-key', credentialGeneration: generation } });
    expect(await observeClaudeGmailRoute({ homePath, env: { HOME: homePath }, modelId: 'claude-opus-4-5', harnessVersion: '2.1.334', ...overrides })).toBeNull();
  });

  it('refuses a symlinked or non-UUID Claude profile', async () => {
    const target = await home({ profile: { oauthAccount: { accountUuid } } });
    const homePath = await home(); await symlink(join(target, '.claude.json'), join(homePath, '.claude.json'));
    expect(await observeClaudeGmailRoute({ homePath, env: { HOME: homePath }, modelId: 'claude-opus-4-5', harnessVersion: '2.1.334' })).toBeNull();
    const bad = await home({ profile: { oauthAccount: { accountUuid: 'not-a-uuid' } } });
    expect(await observeClaudeGmailRoute({ homePath: bad, env: { HOME: bad }, modelId: 'claude-opus-4-5', harnessVersion: '2.1.334' })).toBeNull();
  });
});

describe('Claude Code run registration', () => {
  async function setup(owner = { type: 'personal' as const, ownerId: 'user_owner' }) {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } } });
    const routes = createChatRunRouteRegistry(); const emit = vi.fn(); const lifetime = new AbortController();
    const run = createClaudeGmailRunRoute({ routes, homePath, eligible: true, emit, lifetime: lifetime.signal, onViolation: vi.fn(),
      input: { owner, chatId: 'chat_one', runId: 'run_one', selection: { instanceId: 'claude_code_default', model: 'opus' } as never } });
    return { routes, run, emit, homePath, lifetime };
  }

  it('registers the exact model the CLI reports, then denies after a model change', async () => {
    const f = await setup(); f.run.prepare({ HOME: f.homePath }, '2.1.334'); f.run.observeHarnessVersion('2.1.334');
    f.run.observeModel('claude-opus-4-5-20251101');
    await vi.waitFor(() => expect(f.routes.lookup('user_owner', 'run_one')).not.toBeNull());
    const { binding, entry } = f.routes.lookup('user_owner', 'run_one')!;
    expect(binding.route.modelId).toBe('claude-opus-4-5-20251101');
    expect(entry.instanceId).toBe('claude_code_default');
    expect(await f.routes.resolveIdentity(binding, new AbortController().signal)).not.toBeNull();
    f.run.observeModel('claude-sonnet-4-5-20250929');
    expect(await f.routes.resolveIdentity(binding, new AbortController().signal)).toBeNull();
    f.run.close();
    expect(f.routes.lookup('user_owner', 'run_one')).toBeNull();
  });

  it('registers the probed CLI build and ends the run when the live init line reports another build', async () => {
    const f = await setup(); f.run.prepare({ HOME: f.homePath }, '2.1.334');
    f.run.observeHarnessVersion('2.1.334'); f.run.observeModel('claude-opus-4-5-20251101');
    await vi.waitFor(() => expect(f.routes.lookup('user_owner', 'run_one')).not.toBeNull());
    expect(f.routes.lookup('user_owner', 'run_one')!.entry.identity.harnessVersion).toBe('claude-code-2.1.334');
    f.run.observeHarnessVersion('2.1.335');
    expect(await f.routes.resolveIdentity(f.routes.lookup('user_owner', 'run_one')!.binding, new AbortController().signal)).toBeNull();
  });

  it('registers the build a retained child reports, not the newer executable on disk', async () => {
    const f = await setup(); f.run.prepare({ HOME: f.homePath }, '2.1.334');
    f.run.observeHarnessVersion('2.1.317'); f.run.observeModel('claude-opus-4-5-20251101');
    await vi.waitFor(() => expect(f.routes.lookup('user_owner', 'run_one')).not.toBeNull());
    expect(f.routes.lookup('user_owner', 'run_one')!.entry.identity.harnessVersion).toBe('claude-code-2.1.317');
  });

  it.each([['an unqualified', '2.1.316'], ['a missing', undefined]])('never registers when the init line reports %s build', async (_name, reported) => {
    const f = await setup(); f.run.prepare({ HOME: f.homePath }, '2.1.334');
    if (reported) f.run.observeHarnessVersion(reported);
    f.run.observeModel('claude-opus-4-5-20251101');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.routes.size).toBe(0);
  });

  it('never registers when the executable probe is unqualified', async () => {
    const f = await setup(); f.run.prepare({ HOME: f.homePath }, '2.1.316');
    f.run.observeHarnessVersion('2.1.334'); f.run.observeModel('claude-opus-4-5-20251101');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.routes.size).toBe(0);
  });

  it('never registers organization chats or runs without the call capability', async () => {
    const org = await setup({ type: 'organization' as never, ownerId: 'org_one' });
    org.run.prepare({ HOME: org.homePath }, '2.1.334'); org.run.observeHarnessVersion('2.1.334'); org.run.observeModel('claude-opus-4-5');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(org.routes.size).toBe(0);
    const f = await setup(); f.run.observeHarnessVersion('2.1.334'); f.run.observeModel('claude-opus-4-5');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.routes.size).toBe(0);
  });
});

describe('chat Gmail consent card', () => {
  it('shows the shared consent card and needs the platform proof for the exact digest', async () => {
    const emit = vi.fn(); const prompter = createChatGmailConsentPrompter({ routeLabel: 'Claude Code (claude-opus-4-5) · Claude subscription', emit });
    const decision = prompter.requestConsent(notice, new AbortController().signal);
    const requested = emit.mock.calls[0]![0];
    expect(requested).toMatchObject({ type: 'approval.requested', title: 'Allow this AI to use Gmail data?', risk: 'high', actionDigest: 'd'.repeat(64) });
    expect(requested.safeDescription).toContain('Account: Work');
    expect(requested.safeDescription).toContain('AI route: Claude Code (claude-opus-4-5) · Claude subscription');
    expect(requested.safeDescription).toContain('This permission is separate from connecting Gmail.');
    expect(prompter.has(requested.approvalId)).toBe(true);
    await expect(prompter.submit(requested.approvalId, 'approve', { actionDigest: 'd'.repeat(64) })).rejects.toThrow();
    await expect(prompter.submit(requested.approvalId, 'approve', { platformApprovalProof: 'proof', actionDigest: 'e'.repeat(64) })).rejects.toThrow();
    await prompter.submit(requested.approvalId, 'approve', { platformApprovalProof: 'proof', actionDigest: 'd'.repeat(64) });
    expect(await decision).toEqual({ platformApprovalProof: 'proof' });
    expect(emit.mock.calls[1]![0]).toMatchObject({ type: 'approval.resolved', decision: 'approve' });
  });

  it('resolves false on decline, cancellation and close', async () => {
    const emit = vi.fn(); const prompter = createChatGmailConsentPrompter({ routeLabel: 'route', emit });
    const declined = prompter.requestConsent(notice, new AbortController().signal);
    await prompter.submit(emit.mock.calls[0]![0].approvalId, 'decline');
    expect(await declined).toBe(false);
    const controller = new AbortController(); const cancelled = prompter.requestConsent(notice, controller.signal);
    controller.abort(); expect(await cancelled).toBe(false);
    const open = prompter.requestConsent(notice, new AbortController().signal);
    prompter.close(); expect(await open).toBe(false);
    expect(await prompter.requestConsent(notice, new AbortController().signal)).toBe(false);
  });
});

describe('Claude Code Gmail continuation (saved Gmail data in later turns)', () => {
  const claim = { ownerId: 'user_owner', runId: 'run_one' } as never;
  const probe = async () => '2.1.334';
  async function setup(state: 'ordinary' | 'gmail' | 'unavailable', model = 'claude-opus-4-5-20251101') {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } } });
    const routes = createChatRunRouteRegistry(); const onViolation = vi.fn(); const lifetime = new AbortController();
    const continuation = { continuationState: vi.fn(async () => state), admitContinuation: vi.fn(async () => [claim]),
      recordSession: vi.fn(async () => undefined) };
    const run = createClaudeGmailRunRoute({ routes, homePath, eligible: true, emit: vi.fn(), lifetime: lifetime.signal, continuation, onViolation,
      input: { owner: { type: 'personal', ownerId: 'user_owner' }, chatId: 'chat_one', runId: 'run_one', selection: { instanceId: 'claude_code_default', model } as never } });
    return { routes, run, continuation, onViolation, homePath };
  }
  it('lets an ordinary chat start without registering a route', async () => {
    const f = await setup('ordinary');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, undefined, probe)).toBe('allowed');
    expect(f.routes.size).toBe(0); expect(f.continuation.admitContinuation).not.toHaveBeenCalled();
  });
  it.each(['unavailable'] as const)('denies a chat whose Gmail context is %s', async state => {
    const f = await setup(state);
    expect(await f.run.admitContinuation({ HOME: f.homePath }, undefined, probe)).toBe('denied');
  });
  it('denies a Gmail-bearing chat on a moving model alias', async () => {
    const f = await setup('gmail', 'opus');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, undefined, probe)).toBe('denied');
    expect(f.continuation.admitContinuation).not.toHaveBeenCalled();
  });
  it('re-authorizes on the probed CLI build and denies when the CLI cannot be qualified', async () => {
    const f = await setup('gmail');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, probe)).toBe('allowed');
    expect(f.routes.lookup('user_owner', 'run_one')!.entry.identity.harnessVersion).toBe('claude-code-2.1.334');
    for (const unqualified of [async () => undefined, async () => '2.1.316', async () => { throw new Error('probe failed'); }]) {
      const g = await setup('gmail');
      expect(await g.run.admitContinuation({ HOME: g.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, unqualified)).toBe('denied');
      expect(g.continuation.admitContinuation).not.toHaveBeenCalled();
    }
  });
  it('continues on a retained child build that differs from the upgraded executable', async () => {
    const f = await setup('gmail');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, async () => '2.1.317')).toBe('allowed');
    f.run.prepare({ HOME: f.homePath }, '2.1.334'); f.run.observeHarnessVersion('2.1.317');
    expect(f.onViolation).not.toHaveBeenCalled();
    expect(f.routes.lookup('user_owner', 'run_one')!.entry.identity.harnessVersion).toBe('claude-code-2.1.317');
    f.run.observeHarnessVersion('2.1.334'); expect(f.onViolation).toHaveBeenCalledOnce();
  });
  it('denies when saved Gmail sources are not authorized for this route', async () => {
    const f = await setup('gmail'); f.continuation.admitContinuation.mockRejectedValueOnce(new Error('route_not_approved'));
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, probe)).toBe('denied');
  });
  it('continues only in the already-recorded native session, recorded before launch', async () => {
    const f = await setup('gmail');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, probe)).toBe('allowed');
    expect(f.continuation.recordSession).toHaveBeenCalledWith({ ownerId: 'user_owner', chatId: 'chat_one', sessionId: '923e4567-e89b-42d3-a456-426614174000' });
    f.run.observeSession('923e4567-e89b-42d3-a456-426614174000'); expect(f.onViolation).not.toHaveBeenCalled();
    f.run.observeSession('a23e4567-e89b-42d3-a456-426614174000'); expect(f.onViolation).toHaveBeenCalledOnce();
  });
  it.each([
    ['no resumable native session', undefined],
    ['a canonical-history replay', { sessionId: '923e4567-e89b-42d3-a456-426614174000', canonicalHistoryRequired: true as const }],
    ['a non-UUID session', { sessionId: 'synthetic_session' }],
  ])('denies a Gmail-bearing chat with %s', async (_name, resumeState) => {
    const f = await setup('gmail');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, resumeState, probe)).toBe('denied');
    expect(f.continuation.recordSession).not.toHaveBeenCalled();
  });
  it('denies when the session cannot be recorded before launch', async () => {
    const f = await setup('gmail'); f.continuation.recordSession.mockRejectedValueOnce(new Error('full'));
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, probe)).toBe('denied');
  });
  it('records the session before a tool read releases Gmail data, and refuses without one', async () => {
    const f = await setup('ordinary');
    f.run.prepare({ HOME: f.homePath }, '2.1.334'); f.run.observeHarnessVersion('2.1.334'); f.run.observeModel('claude-opus-4-5-20251101');
    await vi.waitFor(() => expect(f.routes.lookup('user_owner', 'run_one')).not.toBeNull());
    const entry = f.routes.lookup('user_owner', 'run_one')!.entry;
    await expect(entry.beforeRelease!()).rejects.toThrow();
    f.run.observeSession('923e4567-e89b-42d3-a456-426614174000');
    expect(f.continuation.recordSession).not.toHaveBeenCalled();
    await entry.beforeRelease!();
    expect(f.continuation.recordSession).toHaveBeenCalledWith({ ownerId: 'user_owner', chatId: 'chat_one', sessionId: '923e4567-e89b-42d3-a456-426614174000' });
  });
  it('re-authorizes before launch and ends the run on a later model change', async () => {
    const f = await setup('gmail');
    expect(await f.run.admitContinuation({ HOME: f.homePath }, { sessionId: '923e4567-e89b-42d3-a456-426614174000' }, probe)).toBe('allowed');
    expect(f.continuation.admitContinuation).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'user_owner', runId: 'run_one' }));
    expect(f.routes.lookup('user_owner', 'run_one')?.binding.route.modelId).toBe('claude-opus-4-5-20251101');
    f.run.observeModel('claude-opus-4-5-20251101'); expect(f.onViolation).not.toHaveBeenCalled();
    f.run.observeModel('claude-sonnet-4-5-20250929'); expect(f.onViolation).toHaveBeenCalledOnce();
  });
});

describe('Claude transcript location is the one purge erases', () => {
  it('refuses a custom Claude config directory or a foreign HOME', async () => {
    const homePath = await home({ profile: { oauthAccount: { accountUuid } } });
    expect(await observeClaudeGmailRoute({ homePath, env: { HOME: homePath, CLAUDE_CONFIG_DIR: '/elsewhere' }, modelId: 'claude-opus-4-5', harnessVersion: '2.1.334' })).toBeNull();
    expect(await observeClaudeGmailRoute({ homePath, env: { HOME: '/home/someone-else' }, modelId: 'claude-opus-4-5', harnessVersion: '2.1.334' })).toBeNull();
  });
});
