import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authMiddleware } from '../../packages/gateway/src/auth.js';
import { createMatrixMcpCapabilityRegistry } from '../../packages/gateway/src/chat/matrix-mcp-launch.js';
import { proxyIntegrationRequest } from '../../packages/gateway/src/integrations/platform-proxy.js';
import { createIntegrationRoutes } from '../../packages/gateway/src/integrations/routes.js';
import { createNativeGmailActionTransport } from '../../packages/gateway/src/integrations/native-gmail/client.js';
import { GoogleCollectionRefusedError, type GoogleCollectionAdmission } from '../../packages/gateway/src/integrations/collection-hook.js';
import { GOOGLE_PROCESSING_HEADER, verifyGoogleProcessingEnvelope } from '../../packages/gateway/src/google-data/runtime/envelope.js';
import { createChatRunRouteRegistry } from '../../packages/gateway/src/google-data/runtime/chat-run-routes.js';
import { createGmailChatProcessingGate } from '../../packages/gateway/src/google-data/runtime/chat-gmail-gate.js';
import { GoogleCollectionClientError } from '../../packages/gateway/src/google-data/runtime/collection-client.js';
import { callServiceHandler } from '../../packages/kernel/src/tools/integrations.js';
import { gmailChatRefusal, prepareGmailChatProxyRequest } from '../../packages/gateway/src/integrations/gmail-chat-proxy.js';
import type { PlatformDb } from '../../packages/gateway/src/platform-db.js';
import type { PipedreamConnectClient } from '../../packages/gateway/src/integrations/pipedream.js';

// ENG-355 regression: desktop Chat with Claude Code on a Claude subscription could list a
// Matrix-connected Gmail account, but profile/search calls failed with
// "503 Integration service unavailable" because the chat tool path never carried a
// processing envelope. This drives the real call_service handler through the Gateway
// integrations proxy into the Platform call route with native Gmail admission.
const owner = { type: 'personal' as const, ownerId: 'user_claude_owner' };
const platformUser = '323e4567-e89b-42d3-a456-426614174000';
const nativeAccount = '123e4567-e89b-42d3-a456-426614174000';
const pipedreamAccount = '223e4567-e89b-42d3-a456-426614174000';
const machineToken = 'synthetic-machine-token-not-a-live-secret';
const identity = { endpoint: 'https://api.anthropic.com/v1/messages?beta=true', api: 'anthropic-messages' as const, modelId: 'claude-opus-4-5',
  harnessVersion: 'claude-code-2.1.0', harnessId: 'claude-code-cli',
  credential: { kind: 'subscription' as const, fingerprint: 'a'.repeat(64), generation: '523e4567-e89b-42d3-a456-426614174000' } };

function stack(options: { gate?: boolean; pipedream?: boolean; enabled?: boolean; nativeOnly?: boolean } = {}) {
  const rows = [{ id: nativeAccount, user_id: platformUser, service: 'gmail', status: 'active', account_label: 'Work',
    account_email: 'synthetic@example.invalid', scopes: [], connected_at: new Date(0), last_used_at: null,
    pipedream_account_id: `gmail_${nativeAccount}` }];
  if (options.pipedream) rows.push({ ...rows[0]!, id: pipedreamAccount, account_label: 'Legacy', pipedream_account_id: 'apn_legacy' });
  const google = vi.fn(async (url: string) => Response.json(url.endsWith('/profile')
    ? { emailAddress: 'synthetic@example.invalid', messagesTotal: 3 } : { messages: [{ id: 'm1', threadId: 't1' }], resultSizeEstimate: 1 }));
  const legacy = { proxyGet: vi.fn(async () => ({ messages: [] })), proxyPost: vi.fn(), listAccounts: vi.fn(async () => []), getAppInfo: vi.fn(async () => null) };
  const native = createNativeGmailActionTransport({ oauth: { token: async () => 'synthetic-google-token' }, fetcher: google as unknown as typeof fetch });
  const envelopes: unknown[] = [];
  // Platform admission as deployed: native Gmail needs a valid machine-signed envelope for the exact bytes.
  const admit = vi.fn<GoogleCollectionAdmission['admit']>(async (c, connection, path) => {
    const token = c.req.header(GOOGLE_PROCESSING_HEADER);
    if (!token) throw new GoogleCollectionRefusedError();
    envelopes.push(verifyGoogleProcessingEnvelope(token, { method: 'POST', path, body: await c.req.text(), machineToken, ownerId: owner.ownerId }));
    expect(connection.id).toBe(nativeAccount);
    return { beforeSend: async () => undefined, release: async () => undefined };
  });
  const db = { listConnectedServices: vi.fn(async () => rows), getUserById: vi.fn(async () => ({ pipedream_external_id: 'pd_owner' })),
    touchServiceUsage: vi.fn(async () => undefined) };
  const platform = createIntegrationRoutes({ db: db as unknown as PlatformDb, nativeGmailTransport: native,
    ...(options.nativeOnly ? {} : { pipedream: legacy as unknown as PipedreamConnectClient }), webhookSecret: 'synthetic',
    resolveUserId: async () => platformUser, googleCollection: { admit } });
  const platformFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    platform.request(new URL(String(url)).pathname.replace('/internal/integrations', '') || '/', init));

  const capabilities = createMatrixMcpCapabilityRegistry({ configuredOwnerId: owner.ownerId });
  const capability = capabilities.issue({ owner, runId: 'run_claude_sub', scope: 'chat_call', fullAccess: true })!;
  const routes = createChatRunRouteRegistry();
  const requestConsent = vi.fn(async () => ({ platformApprovalProof: 'synthetic-proof' }));
  const runLifetime = new AbortController();
  routes.register({ ownerId: owner.ownerId, chatId: 'chat_claude', runId: 'run_claude_sub', accessSourceId: 'owner_claude_profile',
    identity, routeLabel: 'Claude Opus 4.5 · Claude subscription', requestConsent,
    transcriptSessionId: () => '823e4567-e89b-42d3-a456-426614174000' }, runLifetime.signal);
  let approved = false;
  const prepareCollection = vi.fn(async (binding: { ownerId: string; runId: string }, account: string, signal: AbortSignal,
    consent: typeof requestConsent) => {
    if (!approved) { await consent({ disclosure: {} as never, expiresAt: 'x', actionDigest: 'd'.repeat(64) }, signal); approved = true; }
    const expires = new Date(Date.now() + 600_000).toISOString();
    return { ownerId: binding.ownerId, googleAccountId: account, runId: binding.runId, runtimeHandle: `runtime_${'b'.repeat(32)}`,
      executionGeneration: '1', profileId: '623e4567-e89b-42d3-a456-426614174000', profileRevision: 1,
      consentId: '723e4567-e89b-42d3-a456-426614174000', consentRevision: 1, purposeId: 'mail-assistance',
      routeDigest: 'c'.repeat(64), policyExpiresAt: expires, collectionExpiresAt: expires };
  });
  const recordTranscript = vi.fn(async () => undefined);
  const gate = createGmailChatProcessingGate({ routes, prepareCollection, recordTranscript,
    eligibleRoutes: async () => [{ instanceId: 'matrix_pi_anthropic_api', label: 'Matrix AI · your Anthropic API key' }] });
  const gateway = new Hono();
  gateway.use('*', authMiddleware(machineToken, { resolveMatrixMcpRunContext: capabilities.resolveRunContext }));
  gateway.all('/api/integrations/*', c => proxyIntegrationRequest(c, { targetBase: 'https://platform.test/internal/integrations',
    machineToken, fetcher: platformFetch as unknown as typeof fetch,
    ...(options.gate === false ? {} : { gmailChat: { gate, processingEnabled: () => options.enabled ?? true } }) }));
  // The MCP child's fetcher: real call_service handler with the run-scoped capability bearer.
  vi.stubEnv('MATRIX_AGENT_INTEGRATIONS_TOKEN', capability.token);
  // The MCP server attaches the receipt for the exact tool input the owner's permission mode granted.
  let receipt = '';
  const fetcher = (url: string, init?: RequestInit) => gateway.request(new URL(url).pathname,
    { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-matrix-integration-approval': receipt } });
  const call = async (action: string, params: Record<string, unknown> = {}, label = 'Work') => {
    const input = { service: 'gmail', action, params, label };
    receipt = capability.grantIntegrationTool!('mcp__matrix-integrations__call_service', input)!.receipt;
    return (await callServiceHandler(input, fetcher as never)).content[0]!.text as string;
  };
  return { call, google, admit, envelopes, prepareCollection, requestConsent, legacy, routes, runLifetime, capabilities };
}
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Gmail from Chat through the real call_service tool path (ENG-355)', () => {
  it('reproduces the unsigned 503 when the chat path has no shared Gmail gate', async () => {
    const f = stack({ gate: false });
    expect(await f.call('get_profile')).toBe('Integration service unavailable');
    expect(f.google).not.toHaveBeenCalled();
  });

  it('asks for Gmail consent only on the selected active account and rejects a reused label', async () => {
    const active = { id: nativeAccount, service: 'gmail', account_label: 'Work', connection_method: 'matrix', status: 'active' };
    const expired = { ...active, id: '423e4567-e89b-42d3-a456-426614174000', status: 'reconnect_required' };
    const prepare = vi.fn(async () => ({ status: 'consent_pending' as const }));
    const decide = (selection: { label?: string; connectionId?: string }, inventory = [expired, active]) =>
      prepareGmailChatProxyRequest({
        ownerId: owner.ownerId, runId: 'run_claude_sub', path: '/read-call', machineToken,
        rawBody: JSON.stringify({ service: 'gmail', action: 'get_profile', ...selection }),
        signal: new AbortController().signal, listInventory: async () => inventory,
        options: { processingEnabled: () => true, gate: { prepare } },
      });
    for (const selection of [{}, { label: 'Work', connectionId: active.id }]) {
      prepare.mockClear();
      await decide(selection);
      expect.soft(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ googleAccountId: active.id }));
    }
    prepare.mockClear();
    await decide({ label: 'Work' });
    await decide({ label: 'Work', connectionId: expired.id });
    await decide({ label: 'Work' }, [expired]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each([false, true])('asks the owner once, then completes profile and search on a reviewed route (native only: %s)', async (nativeOnly) => {
    const f = stack({ nativeOnly });
    const profile = await f.call('get_profile');
    expect(profile).toContain('synthetic@example.invalid');
    expect(f.requestConsent).toHaveBeenCalledOnce();
    const search = await f.call('search', { query: 'from:synthetic@example.invalid' }, 'Work');
    expect(search).toContain('"m1"');
    expect(f.requestConsent).toHaveBeenCalledOnce();
    expect(f.envelopes).toHaveLength(2);
    expect(f.envelopes[1]).toMatchObject({ runId: 'run_claude_sub', googleAccountId: nativeAccount, path: '/call' });
  });

  it('explains an unapproved route, keeps the account connected and offers an explicit switch', async () => {
    const f = stack();
    f.prepareCollection.mockRejectedValueOnce(new GoogleCollectionClientError('route_not_approved'));
    const text = await f.call('search', { query: 'invoice' });
    expect(text).toMatch(/Claude Opus 4\.5 · Claude subscription isn't approved to process Gmail data/);
    expect(text).toMatch(/start a new chat with Matrix AI · your Anthropic API key/);
    expect(text).toMatch(/stays connected; don't reconnect/);
    expect(f.google).not.toHaveBeenCalled();
  });

  it('sends nothing when the owner declines and never prompts again in that run', async () => {
    const f = stack();
    f.requestConsent.mockResolvedValueOnce(false as never);
    f.prepareCollection.mockImplementationOnce(async (_binding, _account, signal, consent) => {
      if (await consent({ disclosure: {} as never, expiresAt: 'x', actionDigest: 'd'.repeat(64) }, signal) === false) throw new GoogleCollectionClientError('consent_declined');
      throw new Error('unreachable');
    });
    expect(await f.call('get_profile')).toMatch(/declined Gmail data/);
    expect(await f.call('get_profile')).toMatch(/declined Gmail data/);
    expect(f.requestConsent).toHaveBeenCalledOnce();
    expect(f.google).not.toHaveBeenCalled();
  });

  it('denies a run whose route was never registered, even with a valid chat capability', async () => {
    const f = stack();
    f.runLifetime.abort();
    expect(await f.call('get_profile')).toMatch(/isn't approved to process Gmail data/);
    expect(f.admit).not.toHaveBeenCalled();
  });

  it('says Gmail processing is not enabled on a runtime without the pilot', async () => {
    const f = stack({ enabled: false });
    expect(await f.call('get_profile')).toMatch(/isn't enabled on this computer yet/);
    expect(f.prepareCollection).not.toHaveBeenCalled();
  });

  it('leaves Pipedream Gmail accounts on their existing path without the gate', async () => {
    const f = stack({ pipedream: true });
    await f.call('list_messages', {}, 'Legacy');
    expect(f.prepareCollection).not.toHaveBeenCalled();
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.legacy.proxyGet).toHaveBeenCalled();
  });
});

describe('Gmail chat refusal copy', () => {
  it('explains a retention-unsupported harness and never suggests reconnecting', () => {
    const refusal = gmailChatRefusal({ status: 'route_not_eligible', routeLabel: 'Claude Code (claude-opus-4-5) · Claude subscription',
      reason: 'retention_unsupported', alternatives: [{ instanceId: 'matrix_pi_default', label: 'Matrix AI' }] });
    expect(refusal.status).toBe(403);
    expect(refusal.body).toMatchObject({ code: 'gmail_route_not_eligible', recovery: { action: 'start_new_chat', instanceIds: ['matrix_pi_default'] } });
    expect(refusal.body.error).toBe("Claude Code (claude-opus-4-5) · Claude subscription can't keep Gmail data within Matrix's retention and deletion controls yet, so nothing was read. To use Gmail, start a new chat with Matrix AI. The Gmail account stays connected; don't reconnect it.");
    for (const status of ['consent_pending', 'consent_declined', 'unavailable', 'not_enabled'] as const) {
      expect(gmailChatRefusal({ status } as never).body.error).toMatch(/stays connected; don't reconnect it\.$/);
    }
  });
});
