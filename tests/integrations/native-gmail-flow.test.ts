import { KyselyPGlite } from 'kysely-pglite';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { createPlatformDb, type PlatformDb } from '../../packages/gateway/src/platform-db.js';
import { NativeGmailOAuthManager } from '../../packages/gateway/src/integrations/native-gmail/oauth.js';
import { createNativeGmailActionTransport } from '../../packages/gateway/src/integrations/native-gmail/client.js';
import { createNativeGmailLaunchRoutes } from '../../packages/gateway/src/integrations/native-gmail/routes.js';
import { createIntegrationRoutes } from '../../packages/gateway/src/integrations/routes.js';
import { createCoreConnectedApps } from '../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js';
import type { PipedreamConnectClient } from '../../packages/gateway/src/integrations/pipedream.js';
import { GMAIL_SCOPE } from '../../packages/gateway/src/integrations/native-gmail/types.js';
import { createBotIntegrationClient } from '../../packages/gateway/src/bots/integration-client.js';
import { createBotIntegrationTools } from '../../packages/gateway/src/bots/integration-tools.js';
import { createBotRecipeCatalog } from '../../packages/gateway/src/bots/recipe-catalog.js';
import { createBotStateTransactions } from '../../packages/gateway/src/bots/events.js';
import { ChatRepository } from '../../packages/gateway/src/chat/repository.js';
import { createBotBindingsRepository } from '../../packages/gateway/src/bots/repositories/bindings.js';
import { createBotTasksRepository } from '../../packages/gateway/src/bots/repositories/tasks.js';
import { createBotAccessHandlers } from '../../packages/gateway/src/bots/access-handlers.js';
import { createBotInteractionService } from '../../packages/gateway/src/bots/interactions.js';
import type { BotRuntimeBinding } from '../../packages/gateway/src/bots/runtime-registry.js';
import { BOT, OWNER, createBotStateDatabase, insertChat } from '../gateway/bots/bot-state-support.js';

describe('native Gmail consent through real integration actions', () => {
  let db: PlatformDb; let owner: string; let other: string; let app: Hono; let fetcher: ReturnType<typeof vi.fn>; let legacy: PipedreamConnectClient;
  function mount(legacyClient?: PipedreamConnectClient, isLegacyGmailRetired?: (userId: string) => Promise<boolean>) {
    const oauth = new NativeGmailOAuthManager({ store: db.nativeGmailStore!, clientId: 'matrix-client', clientSecret: 'matrix-secret',
      redirectUri: 'https://app.matrix-os.com/api/integrations/gmail/oauth/callback', encryptionKey: Buffer.alloc(32, 8), fetcher });
    const client = createNativeGmailActionTransport({ oauth, fetcher });
    const resolveUserId = async (c: any) => c.req.header('x-owner') ?? null;
    return new Hono().route('/api/integrations', createIntegrationRoutes({ db, nativeGmail: oauth,
      nativeGmailEligible: async uid => uid === owner, pipedream: legacyClient, nativeGmailTransport: client,
      isLegacyGmailRetired, webhookSecret: 'synthetic-webhook-secret', resolveUserId })).route('/auth', createNativeGmailLaunchRoutes({ oauth, resolveUserId }));
  }
  beforeEach(async () => {
    const instance = await KyselyPGlite.create(); db = createPlatformDb({ dialect: instance.dialect }); await db.migrate();
    owner = (await db.createUser({ clerkId: 'user_owner', handle: 'owner', displayName: 'Owner', email: 'owner@example.test', containerId: 'owner-container', pipedreamExternalId: 'ext-owner' })).id;
    other = (await db.createUser({ clerkId: 'user_other', handle: 'other', displayName: 'Other', email: 'other@example.test', containerId: 'other-container', pipedreamExternalId: 'ext-other' })).id;
    fetcher = vi.fn(async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'private-access', refresh_token: 'private-refresh', token_type: 'Bearer', scope: GMAIL_SCOPE, expires_in: 3600 });
      if (url === 'https://oauth2.googleapis.com/revoke') return new Response(null, { status: 200 });
      if (url.endsWith('/profile')) return Response.json({ emailAddress: 'owner@gmail.test', historyId: '9007199254740993' });
      if (url.includes('/history')) return new Response(null, { status: 404 });
      if (url.includes('/attachments/')) return Response.json({ size: 3, data: Buffer.from([0, 255, 42]).toString('base64url') });
      return Response.json({ id: 'message1', threadId: 'thread1', payload: { body: { data: 'complete' } } });
    });
    const paid = vi.fn(async () => { throw new Error('Paid execution must never run'); });
    legacy = { proxyGet: paid, proxyPost: paid, boundedGmailGet: paid, boundedGmailLabels: paid,
      getAppInfo: async () => null, listAccounts: async () => [], runAction: paid } as unknown as PipedreamConnectClient;
    app = mount(legacy);
  });
  afterEach(async () => db.destroy());
  const post = (app: Hono, path: string, owner: string, body: unknown) => app.request(path, { method: 'POST', headers: { 'x-owner': owner, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const connect = async () => {
    const started = await post(app, '/api/integrations/connect', owner, { service: 'gmail', label: 'Work Gmail' });
    expect(started.status).toBe(200);
    const launch = new URL((await started.json()).url); const state = launch.searchParams.get('state')!;
    const launched = await app.request(`${launch.pathname}${launch.search}`, { headers: { 'x-owner': owner } });
    expect(launched.status).toBe(302);
    const cookie = launched.headers.get('set-cookie')!.split(';')[0]!;
    const complete = await app.request(`/api/integrations/gmail/oauth/callback?state=${state}&code=authorized-code`, { headers: { cookie } });
    expect(complete.status).toBe(200); expect(await complete.text()).not.toContain('private-access');
    return { state, cookie };
  };
  it('connects, reads, writes, refreshes and revokes an eligible Gmail account without a Pipedream client', async () => {
    owner = (await db.createUser({ clerkId: 'user_native_only', handle: 'native-only', displayName: 'Native',
      email: 'native-only@example.test', containerId: 'native-only-container' })).id;
    app = mount();
    expect(await (await app.request('/api/integrations/available')).json()).toMatchObject([
      { id: 'gmail', logoUrl: expect.stringMatching(/^https:\/\/www\.gstatic\.com\//) },
    ]);
    const options = (uid: string) => app.request('/api/integrations/gmail/connection-options', { headers: { 'x-owner': uid } });
    expect(await (await options(owner)).json()).toEqual({ methods: ['matrix'], defaultMethod: 'matrix' });
    expect((await options(other)).status).toBe(403);
    const legacyRequested = await post(app, '/api/integrations/connect', owner, { service: 'gmail', connectionMethod: 'pipedream' });
    expect(legacyRequested.status).toBe(503);
    await connect();
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    const row = (await db.listConnectedServices(owner))[0]!;
    const sync = await post(app, '/api/integrations/sync', owner, {});
    expect(await sync.json()).toMatchObject({ synced: 0, services: [{ id: row.id, connection_method: 'matrix' }] });

    const action = { service: 'gmail', label: 'Work Gmail', connectionId: row.id };
    const read = await post(app, '/api/integrations/read-call', owner, { ...action, action: 'get_profile' });
    expect(await read.json()).toMatchObject({ data: { emailAddress: 'owner@gmail.test' } });
    const drafted = await post(app, '/api/integrations/call', owner, { ...action, action: 'create_draft', params: { subject: 'Test', body: 'Synthetic message' } });
    expect(drafted.status).toBe(200);
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/drafts'))).toBe(true);
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    expect((await post(app, `/api/integrations/${row.id}/refresh`, owner, {})).status).toBe(200);
    const revoke = await app.request(`/api/integrations/${row.id}`, { method: 'DELETE', headers: { 'x-owner': owner } });
    expect(revoke.status).toBe(200);
    expect(await db.listConnectedServices(owner)).toEqual([]);
    expect(fetcher.mock.lastCall?.[0]).toBe('https://oauth2.googleapis.com/revoke');
  });

  it('uses the saved native mailbox ID across a label collision and never replaces a removed mailbox', async () => {
    await connect();
    const [first] = await db.listConnectedServices(owner);
    expect(first?.account_email).toBe('owner@gmail.test');
    fetcher.mockResolvedValueOnce(Response.json({
      access_token: 'second-access', refresh_token: 'second-refresh', token_type: 'Bearer', scope: GMAIL_SCOPE, expires_in: 3600,
    })).mockResolvedValueOnce(Response.json({ emailAddress: 'second@gmail.test', historyId: '101' }));
    await connect();
    const both = await db.listConnectedServices(owner);
    expect(both).toHaveLength(2);
    const second = both.find(row => row.id !== first!.id)!;
    expect(second.account_label).toBe(first!.account_label);
    expect(second.account_email).toBe('second@gmail.test');
    const action = { service: 'gmail', action: 'get_profile', label: first!.account_label };
    const binding = { service: 'gmail', accountLabel: first!.account_label, connectionId: first!.id, expectedEmail: first!.account_email };
    const read = (accountBinding = binding) => post(app, '/api/integrations/read-call', owner, { ...action, accountBinding });
    const call = (connectionId?: string, label = action.label) =>
      post(app, '/api/integrations/call', owner, { ...action, label, connectionId });
    fetcher.mockClear();
    expect((await read()).status).toBe(200);
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get('authorization')).toBe('Bearer private-access');
    expect((await call(second.id)).status).toBe(200);
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get('authorization')).toBe('Bearer second-access');
    fetcher.mockClear();
    expect((await call()).status).toBe(409);
    expect((await read({ ...binding, expectedEmail: second.account_email })).status).toBe(403);
    expect((await call(first!.id, 'Different label')).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();

    const removed = await app.request('/api/integrations/' + first!.id, { method: 'DELETE', headers: { 'x-owner': owner } });
    expect(removed.status).toBe(200);
    fetcher.mockClear();
    expect((await read()).status).toBeGreaterThanOrEqual(400);
    expect((await call(first!.id)).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(legacy.proxyGet).not.toHaveBeenCalled();
  });

  it('keeps a saved Gmail label ambiguous after the original account expires', async () => {
    app = mount();
    await connect();
    const [first] = await db.listConnectedServices(owner);
    const action = { service: 'gmail', label: 'Work Gmail', action: 'get_profile' };
    const read = () => post(app, '/api/integrations/read-call', owner, action);
    expect((await read()).status).toBe(200);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'other-access', refresh_token: 'other-refresh',
      token_type: 'Bearer', scope: GMAIL_SCOPE, expires_in: 3600 }));
    fetcher.mockResolvedValueOnce(Response.json({ emailAddress: 'second@gmail.test' }));
    await connect();
    const second = (await db.listConnectedServices(owner)).find(row => row.id !== first!.id)!;
    expect((await read()).status).toBe(409);
    fetcher.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    expect((await post(app, `/api/integrations/${first!.id}/refresh`, owner, {})).ok).toBe(false);
    expect((await db.getConnectedService(first!.id))?.status).toBe('expired');
    expect((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second.id]);
    fetcher.mockClear();
    expect.soft((await read()).status).toBe(409);
    expect.soft((await post(app, '/api/integrations/call', owner, { ...action, action: 'create_draft',
      params: { subject: 'Test', body: 'Synthetic message' } })).status).toBe(409);
    expect.soft(fetcher.mock.calls.length).toBe(0);
    const inventory = await app.request('/api/integrations', { headers: { 'x-owner': owner } });
    expect.soft(await inventory.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first!.id, status: 'reconnect_required' }),
      expect.objectContaining({ id: second.id, status: 'active' }),
    ]));
    expect((await post(app, '/api/integrations/read-call', owner, { ...action, connectionId: second.id })).status).toBe(200);
    await connect();
    expect((await db.getConnectedService(first!.id))?.status).toBe('active');
  });

  it('marks an old Gmail row for reconnection when starting without a legacy client', async () => {
    app = mount();
    const saved = await db.connectService({ userId: owner, service: 'gmail', pipedreamAccountId: 'apn_old',
      accountLabel: 'Old Gmail', scopes: [] });
    const headers = { 'x-owner': owner };

    expect(await (await app.request('/api/integrations', { headers })).json()).toMatchObject([
      { id: saved.id, status: 'reconnect_required', connection_method: 'pipedream' },
    ]);
    expect(await (await app.request(`/api/integrations/${saved.id}/status`, { headers })).json()).toMatchObject({
      id: saved.id, status: 'reconnect_required', connection_method: 'pipedream',
    });
    expect((await app.request(`/api/integrations/${saved.id}`, { headers, method: 'DELETE' })).status).toBe(503);
    expect((await db.getConnectedService(saved.id))?.status).toBe('active');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports an app as missing Gmail until its owner reconnects after retirement', async () => {
    let retired = false;
    app = mount(legacy, async uid => uid === owner && retired);
    await db.connectService({ userId: owner, service: 'gmail', pipedreamAccountId: 'apn_old',
      accountLabel: 'Old Gmail', scopes: [] });
    const appBody = { name: 'Inbox review', slug: 'inbox-review', integrations: { required: ['gmail'] } };
    const ready = { connected: ['gmail'], missing: [], ready: true };
    const missing = { connected: [], missing: ['gmail'], ready: false };
    const created = await post(app, '/api/integrations/apps', owner, appBody);
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body.integration_status).toEqual(ready);
    const readApp = () => app.request(`/api/integrations/apps/${body.id}`, { headers: { 'x-owner': owner } });

    retired = true;
    expect(await (await readApp()).json()).toMatchObject({ integration_status: missing });
    const second = await post(app, '/api/integrations/apps', owner, { ...appBody, slug: 'inbox-review-two' });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ integration_status: missing });

    await connect();
    expect(await (await readApp()).json()).toMatchObject({ integration_status: ready });
  });

  it('retires only the selected owner’s legacy Gmail execution and keeps explicit revocation', async () => {
    const retired = async (uid: string) => uid === owner;
    const revokeAccount = vi.fn(async () => undefined);
    const createConnectToken = vi.fn();
    const listAccounts = vi.fn(async () => [{ id: 'apn_new', app: 'gmail', email: 'legacy-new@example.test' }]);
    legacy = { ...legacy, revokeAccount, createConnectToken, listAccounts };
    app = mount(legacy, retired);
    const saved = await db.connectService({ userId: owner, service: 'gmail', pipedreamAccountId: 'apn_old',
      accountLabel: 'Old Gmail', accountEmail: 'owner@example.test', scopes: [] });
    const options = (uid: string) => app.request('/api/integrations/gmail/connection-options', { headers: { 'x-owner': uid } });
    expect(await (await options(owner)).json()).toEqual({ methods: ['matrix'], defaultMethod: 'matrix' });
    expect(await (await options(other)).json()).toEqual({ methods: ['pipedream'], defaultMethod: 'pipedream' });
    expect((await post(app, '/api/integrations/connect', owner, { service: 'gmail', connectionMethod: 'pipedream' })).status).toBe(409);
    expect(createConnectToken).not.toHaveBeenCalled();

    const action = { service: 'gmail', connectionId: saved.id, label: 'Old Gmail', action: 'get_profile' };
    for (const path of ['call', 'read-call']) {
      const response = await post(app, `/api/integrations/${path}`, owner, action);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'gmail_legacy_retired' });
    }
    expect((await post(app, `/api/integrations/${saved.id}/refresh`, owner, {})).status).toBe(409);
    const directSync = await post(app, '/api/integrations/sync?service=gmail', owner, {});
    expect(await directSync.json()).toMatchObject({ synced: 0, services: [{ id: saved.id, status: 'reconnect_required' }] });
    expect(listAccounts).not.toHaveBeenCalled();
    const synced = await post(app, '/api/integrations/sync', owner, {});
    expect(listAccounts).toHaveBeenCalledTimes(1);
    expect(await synced.json()).toMatchObject({ synced: 0, services: [{ id: saved.id, status: 'reconnect_required' }] });
    const event = JSON.stringify({ external_user_id: 'ext-owner', account_id: 'apn_late', app: 'gmail' });
    const signature = createHmac('sha256', 'synthetic-webhook-secret').update(event).digest('hex');
    const callback = await app.request('/api/integrations/webhook/connected', { method: 'POST', headers: { 'x-pd-signature': signature }, body: event });
    expect(callback.status).toBe(200);
    expect(await db.listConnectedServices(owner)).toMatchObject([{ id: saved.id }]);

    const core = createCoreConnectedApps({ db, pipedream: legacy, isLegacyGmailRetired: retired });
    expect(await core.list(owner)).toEqual([]);
    await expect(core.call({ userId: owner, connectionId: saved.id, action: 'get_profile', arguments: {}, signal: new AbortController().signal })).rejects.toThrow();
    expect(legacy.proxyGet).not.toHaveBeenCalled();
    expect(revokeAccount).not.toHaveBeenCalled();
    const disabled = await app.request(`/api/integrations/${saved.id}`, { method: 'DELETE', headers: { 'x-owner': owner } });
    expect(disabled.status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith('apn_old');
  });
  it('connects, lists safe account metadata, reads and sends directly, retaining scoped permissions', async () => {
    await connect();
    const listed = await app.request('/api/integrations', { headers: { 'x-owner': owner } });
    expect(listed.status).toBe(200); const text = await listed.text(); expect(text).not.toContain('private-refresh'); expect(text).not.toContain('encrypted_credentials');
    const read = await post(app, '/api/integrations/read-call', owner, { service: 'gmail', label: 'Work Gmail', action: 'get_message', params: { messageId: 'message1' } });
    expect(read.status).toBe(200); expect((await read.json()).data.id).toBe('message1');
    const denied = await post(app, '/api/integrations/read-call', owner, { service: 'gmail', label: 'Work Gmail', action: 'send_email', params: { to: 'person@example.test', subject: 'test', body: 'body' } });
    expect(denied.status).toBe(403);
    const sent = await post(app, '/api/integrations/call', owner, { service: 'gmail', label: 'Work Gmail', action: 'send_email', params: { to: 'person@example.test', subject: 'test', body: 'body' } });
    expect(sent.status).toBe(200);
    expect(legacy.proxyGet).not.toHaveBeenCalled(); expect(legacy.proxyPost).not.toHaveBeenCalled(); expect(legacy.runAction).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.every(([url]) => !String(url).includes('pipedream'))).toBe(true);
  });
  it('saves a native draft through the advertised action without sending it', async () => {
    await connect();
    const params = { subject: 'Review this draft', body: 'Synthetic content' };
    const denied = await post(app, '/api/integrations/read-call', owner,
      { service: 'gmail', label: 'Work Gmail', action: 'create_draft', params });
    expect(denied.status).toBe(403);
    const drafted = await post(app, '/api/integrations/call', owner,
      { service: 'gmail', label: 'Work Gmail', action: 'create_draft', params });
    expect(drafted.status).toBe(200);
    const drafts = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/drafts'));
    expect(drafts).toHaveLength(1);
    const request = drafts[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(request[1].body))).toEqual({ message: { raw: expect.any(String) } });
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages/send'))).toBe(false);
    expect(legacy.proxyPost).not.toHaveBeenCalled();
  });
  it('rejects consent URL sharing, callback replay and cross-owner reads', async () => {
    const { state, cookie } = await connect();
    expect((await app.request(`/auth/gmail?state=${state}`, { headers: { 'x-owner': other } })).status).toBe(403);
    expect((await app.request(`/api/integrations/gmail/oauth/callback?state=${state}&code=code`, { headers: { cookie } })).status).toBe(502);
    const count = fetcher.mock.calls.length;
    const denied = await post(app, '/api/integrations/read-call', other, { service: 'gmail', label: 'Work Gmail', action: 'get_message', params: { messageId: 'message1' } });
    expect(denied.status).toBe(400); expect(fetcher.mock.calls.length).toBe(count);
  });
  it('returns explicit history recovery without pretending an expired cursor is current', async () => {
    await connect();
    const response = await post(app, '/api/integrations/read-call', owner, { service: 'gmail', label: 'Work Gmail', action: 'list_history', params: { startHistoryId: '9007199254740993' } });
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: 'gmail_history_expired', resync_required: true });
  });
  it('requires an exact bot grant and approval before sending through direct Gmail', async () => {
    await connect();
    const row = (await db.listConnectedServices(owner))[0]!;
    const state = await createBotStateDatabase();
    try {
      const chatId = 'chat_directgmail'; const at = new Date().toISOString();
      await insertChat(state.db, chatId);
      await createBotBindingsRepository(state.db).bindDirect({ ownerId: OWNER, botId: BOT, chatId, now: at });
      const task = await createBotTasksRepository(state.db).create({ ownerId: OWNER, botId: BOT, chatId, now: at });
      const client = createBotIntegrationClient(async (actor, request) => {
        expect(actor).toBe(OWNER);
        return app.request(request.path === '/' ? '/api/integrations' : `/api/integrations${request.path}`, { method: request.method, signal: request.signal,
          headers: { 'x-owner': owner, 'content-type': 'application/json' }, ...(request.body ? { body: JSON.stringify(request.body) } : {}) });
      });
      const transact = createBotStateTransactions(new ChatRepository(state.db as never));
      const tools = createBotIntegrationTools({ client, transact,
        recipes: createBotRecipeCatalog([{ recipeId: 'gmail-direct', version: '1', name: 'Mail helper', description: 'Mail helper', instructions: 'Help with mail',
          capabilities: ['integration.call'], integrations: [{ service: 'gmail', effects: ['read', 'send'], required: true }], output: 'Mail result' }]),
        agents: { get: async () => ({ id: BOT, recipeRef: { recipeId: 'gmail-direct', version: '1' } }) as never } });
      const interactions = createBotInteractionService({ transact, handlers: createBotAccessHandlers({ tools }) });
      const pending = () => state.db.selectFrom('bot_interactions').select(['interaction_id', 'revision'])
        .where('status', '=', 'pending').executeTakeFirstOrThrow();
      const binding: BotRuntimeBinding = { runtimeHandle: `runtime_${'c'.repeat(32)}`, executionGeneration: '1', ownerId: OWNER, botId: BOT,
        chatId, taskId: task.taskId, runId: 'run_directmail1', rootFingerprint: 'f'.repeat(64),
        route: { api: 'anthropic-messages', modelId: 'claude-sonnet-5', input: ['text'], contextWindow: 200000, maxOutputTokens: 8192 },
        accessSourceId: 'matrix_included', capabilities: ['integration.call'], requestClass: 'interactive' };
      const send = { service: 'gmail', action: 'send_email', connectionId: row.id, params: { to: 'person@example.test', subject: 'Test', body: 'Hello' } };
      const sends = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages/send')).length;
      expect((await tools.call(binding, send)).content[0]).toMatchObject({ text: expect.stringContaining('which Gmail account') });
      expect(sends()).toBe(0);
      const choice = await pending();
      await interactions.resolve(OWNER, chatId, choice.interaction_id, { kind: 'account_choice',
        baseRevision: Number(choice.revision), connectionId: row.id });
      expect((await tools.call(binding, send)).content[0]).toMatchObject({ text: expect.stringContaining('asked to approve') });
      expect(sends()).toBe(0);
      const approval = await pending();
      await interactions.resolve(OWNER, chatId, approval.interaction_id, { kind: 'approval',
        baseRevision: Number(approval.revision), decision: 'approve' });
      expect((await tools.call({ ...binding, runId: 'run_directmail2' }, send)).ok).toBe(true);
      expect(sends()).toBe(1); expect(legacy.proxyPost).not.toHaveBeenCalled(); expect(legacy.runAction).not.toHaveBeenCalled();
      await tools.call({ ...binding, runId: 'run_directmail3' }, send);
      expect(sends()).toBe(1);
    } finally { await state.destroy(); }
  });
});
