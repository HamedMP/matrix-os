import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { isWorkspaceProviderAccount, loadClickUpConnectConfig, loadTodoistConnectConfig, loadHubSpotConnectConfig, loadStripeConnectConfig, loadXeroConnectConfig, loadQuickBooksConnectConfig, loadZoomConnectConfig, loadXConnectConfig, loadAsanaConnectConfig, loadBoxConnectConfig, loadDiscordConnectConfig, loadDropboxConnectConfig, loadGitHubConnectConfig, loadIntercomConnectConfig, loadJiraConnectConfig, loadPlatformWorkspaceConfig, loadSlackConnectConfig } from '../../packages/platform/src/google-workspace-startup.js';
import { workspaceAccountId, WORKSPACE_OAUTH_SERVICES } from '../../packages/gateway/src/integrations/google-workspace/types.js';
import { createZoomDeauthorizationRoutes } from '../../packages/gateway/src/integrations/zoom-connect-apps/deauthorization.js';
import { createApp } from '../../packages/platform/src/main.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from './proxy-routing-test-utils.js';

const headers = { host: 'app.matrix-os.com' };

it.each(WORKSPACE_OAUTH_SERVICES)('keeps the %s gateway account in the direct cleanup path', service => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  expect(isWorkspaceProviderAccount(workspaceAccountId(id, service))).toBe(true);
  expect(isWorkspaceProviderAccount('apn_' + id)).toBe(false);
});

describe.each(['google-workspace', 'linear', 'slack', 'discord', 'github', 'notion', 'jira', 'dropbox', 'box', 'zendesk', 'asana', 'intercom', 'airtable', 'clickup', 'todoist', 'hubspot', 'stripe', 'xero', 'quickbooks', 'zoom', 'twitter'])('Matrix %s launcher routing', family => {
  const launch = `/api/integrations/${family}/oauth/authorize`;
  const callback = `/api/integrations/${family}/oauth/callback`;
  const target = `${launch}?state=${'a'.repeat(43)}`;
  let db: PlatformDB;
  beforeEach(async () => { db = await setupProxyRoutingTest(); });
  afterEach(async () => { await cleanupProxyRoutingTest(db); });

  function fixture() {
    const authorize = vi.fn();
    const completed = vi.fn();
    const integrationRoutes = new Hono()
      .get(`/${family}/oauth/authorize`, c => { authorize(); return c.json({ owner: c.get('platformUserId') }); })
      .get(`/${family}/oauth/callback`, c => { completed(); return c.json({ checkedStoredProof: true }); });
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret', integrationRoutes,
      env: { MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED: 'false', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_matrix' },
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        if (token !== 'clerk-fixture') throw new Error('invalid token');
        return { sub: 'user_alice' };
      } }) });
    return { app, authorize, completed };
  }

  it('resumes an exact owner sign-in target opened by a desktop browser', async () => {
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    await insertUserMachine(db, {
      machineId: '9f05824c-8d0a-4d83-9cb4-b312d43ff138', clerkUserId: 'user_alice', handle: 'alice',
      runtimeSlot: 'primary', status: 'running', hetznerServerId: 123482, publicIPv4: '203.0.113.33',
      imageVersion: 'matrix-os-host-fixture', serverType: 'cpx22', provisionedAt: '2026-05-31T12:00:00.000Z',
    });
    const { app, authorize } = fixture();
    const start = await app.request(target, { headers });
    expect(start.status).toBe(200);
    expect(await start.text()).toContain(`var redirectTarget = ${JSON.stringify(target)};`);
    expect(authorize).not.toHaveBeenCalled();
    expect((await app.request(`${target}&state=duplicate`, { headers })).status).toBe(401);
    const authorization = 'Bearer clerk-fixture';
    const exchange = await app.request('/api/auth/app-session', { method: 'POST',
      headers: { ...headers, authorization, 'content-type': 'application/json' }, body: JSON.stringify({ redirectTo: target }) });
    expect(exchange.status).toBe(200);
    const exchanged = await exchange.json();
    expect(exchanged).toEqual({ redirectTo: target });
    const resumed = await app.request(exchanged.redirectTo, { headers: { ...headers, authorization } });
    expect(await resumed.json()).toEqual({ owner: 'user_alice' });
    expect(authorize).toHaveBeenCalledOnce();
  });

  it('dispatches only the exact public GET callback', async () => {
    const { app, completed } = fixture();
    expect((await app.request(`${callback}?code=example`, { headers })).status).toBe(200);
    expect((await app.request(callback, { method: 'POST', headers })).status).toBe(401);
    expect((await app.request(`${callback}/extra`, { headers })).status).toBe(401);
    expect(completed).toHaveBeenCalledOnce();
  });
});


it('loads only a separately configured Slack Connect Apps OAuth client', () => {
  const messaging = { SLACK_CLIENT_ID: '333.444', SLACK_CLIENT_SECRET: 'messaging-secret', SLACK_TOKEN_ENCRYPTION_KEY: 'm'.repeat(43) };
  const direct = { ...messaging, SLACK_CONNECT_OAUTH_CLIENT_ID: '111.222', SLACK_CONNECT_OAUTH_CLIENT_SECRET: 'connect-secret',
    SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    SLACK_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/slack/oauth/callback' };
  expect(loadSlackConnectConfig(messaging)).toBeUndefined();
  expect(loadSlackConnectConfig(direct)).toMatchObject({ clientId: '111.222', clientSecret: 'connect-secret' });
  expect(() => loadSlackConnectConfig({ ...direct, SLACK_CONNECT_OAUTH_CLIENT_ID: messaging.SLACK_CLIENT_ID })).toThrow();
  expect(() => loadSlackConnectConfig({ ...direct, SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: messaging.SLACK_TOKEN_ENCRYPTION_KEY })).toThrow();
  expect(() => loadSlackConnectConfig({ ...direct, SLACK_CONNECT_OAUTH_CALLBACK_URL: direct.SLACK_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
});

it('requires dedicated Discord credentials with the exact browser callback', () => {
  const discord = { DISCORD_CONNECT_OAUTH_CLIENT_ID: '123456789012345678',
    DISCORD_CONNECT_OAUTH_CLIENT_SECRET: 'test-secret', DISCORD_CONNECT_BOT_TOKEN: 'test-bot',
    DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    DISCORD_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/discord/oauth/callback' };
  expect(loadDiscordConnectConfig({})).toBeUndefined();
  expect(loadDiscordConnectConfig(discord)).toMatchObject({ clientId: discord.DISCORD_CONNECT_OAUTH_CLIENT_ID,
    botToken: discord.DISCORD_CONNECT_BOT_TOKEN });
  expect(() => loadDiscordConnectConfig({ ...discord, DISCORD_CONNECT_BOT_TOKEN: undefined })).toThrow();
  expect(() => loadDiscordConnectConfig({ ...discord, DISCORD_CONNECT_BOT_TOKEN: discord.DISCORD_CONNECT_OAUTH_CLIENT_SECRET })).toThrow();
  expect(() => loadDiscordConnectConfig({ ...discord, DISCORD_CONNECT_OAUTH_CALLBACK_URL: 'https://wrong.test/api/integrations/discord/oauth/callback' })).toThrow();
});

it('loads only a separately configured GitHub Connect Apps OAuth client', () => {
  const mcp = { MCP_OAUTH_GITHUB_CLIENT_ID: 'Ov23existing', MCP_OAUTH_GITHUB_CLIENT_SECRET: 'mcp-secret',
    MCP_CREDENTIAL_ENCRYPTION_KEY: 'm'.repeat(43) };
  const direct = { ...mcp, GITHUB_CONNECT_OAUTH_CLIENT_ID: 'Ov23connect', GITHUB_CONNECT_OAUTH_CLIENT_SECRET: 'connect-secret',
    GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    GITHUB_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/github/oauth/callback' };
  expect(loadGitHubConnectConfig(mcp)).toBeUndefined();
  expect(loadGitHubConnectConfig(direct)).toMatchObject({ clientId: 'Ov23connect', clientSecret: 'connect-secret' });
  expect(() => loadGitHubConnectConfig({ ...direct, GITHUB_CONNECT_OAUTH_CLIENT_ID: mcp.MCP_OAUTH_GITHUB_CLIENT_ID })).toThrow();
  expect(() => loadGitHubConnectConfig({ ...direct, GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY: mcp.MCP_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
  expect(() => loadGitHubConnectConfig({ ...direct, GITHUB_CONNECT_OAUTH_CALLBACK_URL: direct.GITHUB_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
});

it('requires dedicated Jira credential configuration and an exact callback', () => {
  const jira = { JIRA_CONNECT_OAUTH_CLIENT_ID: 'matrix-jira-id', JIRA_CONNECT_OAUTH_CLIENT_SECRET: 'jira-secret',
    JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'j'.repeat(43),
    JIRA_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/jira/oauth/callback' };
  expect(loadJiraConnectConfig({})).toBeUndefined();
  expect(loadJiraConnectConfig(jira)).toMatchObject({ clientId: jira.JIRA_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadJiraConnectConfig({ ...jira, JIRA_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadJiraConnectConfig({ ...jira, JIRA_CONNECT_OAUTH_CALLBACK_URL: jira.JIRA_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadJiraConnectConfig({ ...jira, DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY: jira.JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires dedicated Dropbox credentials and the exact callback', () => {
  const dropbox = { DROPBOX_CONNECT_OAUTH_CLIENT_ID: 'matrix-dropbox-id', DROPBOX_CONNECT_OAUTH_CLIENT_SECRET: 'dropbox-secret',
    DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'd'.repeat(43),
    DROPBOX_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/dropbox/oauth/callback' };
  expect(loadDropboxConnectConfig({})).toBeUndefined();
  expect(loadDropboxConnectConfig(dropbox)).toMatchObject({ clientId: dropbox.DROPBOX_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadDropboxConnectConfig({ ...dropbox, DROPBOX_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadDropboxConnectConfig({ ...dropbox, DROPBOX_CONNECT_OAUTH_CALLBACK_URL: dropbox.DROPBOX_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadDropboxConnectConfig({ ...dropbox, JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: dropbox.DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('uses a dedicated Box REST OAuth client and exact callback', () => {
  const box = { BOX_CONNECT_OAUTH_CLIENT_ID: 'matrix-box-id', BOX_CONNECT_OAUTH_CLIENT_SECRET: 'box-secret',
    BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64url'),
    BOX_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/box/oauth/callback' };
  expect(loadBoxConnectConfig({})).toBeUndefined();
  expect(loadBoxConnectConfig(box)).toMatchObject({ clientId: box.BOX_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadBoxConnectConfig({ ...box, BOX_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadBoxConnectConfig({ ...box, BOX_CONNECT_OAUTH_CALLBACK_URL: box.BOX_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadBoxConnectConfig({ ...box, MCP_OAUTH_BOX_CLIENT_ID: box.BOX_CONNECT_OAUTH_CLIENT_ID })).toThrow();
  expect(() => loadBoxConnectConfig({ ...box, MCP_OAUTH_BOX_CLIENT_SECRET: box.BOX_CONNECT_OAUTH_CLIENT_SECRET })).toThrow();
  expect(() => loadBoxConnectConfig({ ...box, DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: box.BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires a separate Asana REST app and exact Matrix HTTPS callback', () => {
  const mcp = { MCP_OAUTH_ASANA_CLIENT_ID: '333444', MCP_OAUTH_ASANA_CLIENT_SECRET: 'mcp-fixture-secret' };
  const direct = { ...mcp, ASANA_CONNECT_OAUTH_CLIENT_ID: '111222', ASANA_CONNECT_OAUTH_CLIENT_SECRET: 'connect-fixture-secret',
    ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    ASANA_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/asana/oauth/callback' };
  expect(loadAsanaConnectConfig(mcp)).toBeUndefined();
  expect(loadAsanaConnectConfig(direct)).toMatchObject({ clientId: '111222', clientSecret: 'connect-fixture-secret' });
  expect(() => loadAsanaConnectConfig({ ...direct, ASANA_CONNECT_OAUTH_CLIENT_ID: mcp.MCP_OAUTH_ASANA_CLIENT_ID })).toThrow();
  expect(() => loadAsanaConnectConfig({ ...direct, ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: direct.ASANA_CONNECT_OAUTH_CLIENT_SECRET })).toThrow();
  expect(() => loadAsanaConnectConfig({ ...direct, ASANA_CONNECT_OAUTH_CALLBACK_URL: direct.ASANA_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
});

it('loads the installed Intercom OAuth capability only with its exact callback and independent credentials', () => {
  const intercom = { INTERCOM_CONNECT_OAUTH_CLIENT_ID: 'matrix-intercom-id', INTERCOM_CONNECT_OAUTH_CLIENT_SECRET: 'intercom-secret',
    INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'i'.repeat(43),
    INTERCOM_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/intercom/oauth/callback' };
  expect(loadPlatformWorkspaceConfig({})).toBeUndefined();
  expect(loadPlatformWorkspaceConfig(intercom)).toMatchObject({ intercom: { clientId: intercom.INTERCOM_CONNECT_OAUTH_CLIENT_ID } });
  expect(() => loadIntercomConnectConfig({ ...intercom, INTERCOM_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadIntercomConnectConfig({ ...intercom, INTERCOM_CONNECT_OAUTH_CALLBACK_URL: intercom.INTERCOM_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadIntercomConnectConfig({ ...intercom, ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: intercom.INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires dedicated ClickUp credentials and the exact callback', () => {
  const clickup = { CLICKUP_CONNECT_OAUTH_CLIENT_ID: 'matrix-clickup-id', CLICKUP_CONNECT_OAUTH_CLIENT_SECRET: 'clickup-secret',
    CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    CLICKUP_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/clickup/oauth/callback' };
  expect(loadClickUpConnectConfig({})).toBeUndefined();
  expect(loadClickUpConnectConfig(clickup)).toMatchObject({ clientId: clickup.CLICKUP_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadClickUpConnectConfig({ ...clickup, CLICKUP_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadClickUpConnectConfig({ ...clickup, CLICKUP_CONNECT_OAUTH_CALLBACK_URL: clickup.CLICKUP_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadClickUpConnectConfig({ ...clickup, JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: clickup.CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires dedicated Todoist credential configuration and an exact callback', () => {
  const todoist = { TODOIST_CONNECT_OAUTH_CLIENT_ID: 'matrix-todoist-id', TODOIST_CONNECT_OAUTH_CLIENT_SECRET: 'test-secret',
    TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 't'.repeat(43),
    TODOIST_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/todoist/oauth/callback' };
  expect(loadTodoistConnectConfig({})).toBeUndefined();
  expect(loadTodoistConnectConfig(todoist)).toMatchObject({ clientId: todoist.TODOIST_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadTodoistConnectConfig({ ...todoist, TODOIST_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadTodoistConnectConfig({ ...todoist, TODOIST_CONNECT_OAUTH_CALLBACK_URL: todoist.TODOIST_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadTodoistConnectConfig({ ...todoist, JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: todoist.TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('loads only the dedicated HubSpot REST app with the exact callback', () => {
  const managed = { MCP_OAUTH_HUBSPOT_CLIENT_ID: '41719c68-a087-4de0-a076-636a3da99d44', MCP_OAUTH_HUBSPOT_CLIENT_SECRET: 'mcp-secret' };
  const hubspot = { ...managed, HUBSPOT_CONNECT_OAUTH_CLIENT_ID: '51365516-be92-4419-869a-2c391d7abf2e',
    HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET: 'fixture-hubspot-secret', HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'h'.repeat(43),
    HUBSPOT_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/hubspot/oauth/callback' };
  expect(loadPlatformWorkspaceConfig(managed)).toBeUndefined();
  expect(loadPlatformWorkspaceConfig(hubspot)?.hubspot?.clientId).toBe(hubspot.HUBSPOT_CONNECT_OAUTH_CLIENT_ID);
  expect(() => loadHubSpotConnectConfig({ ...hubspot, HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadHubSpotConnectConfig({ ...hubspot, HUBSPOT_CONNECT_OAUTH_CALLBACK_URL: `${hubspot.HUBSPOT_CONNECT_OAUTH_CALLBACK_URL}?host=other` })).toThrow();
  expect(() => loadHubSpotConnectConfig({ ...hubspot, HUBSPOT_CONNECT_OAUTH_CLIENT_ID: managed.MCP_OAUTH_HUBSPOT_CLIENT_ID })).toThrow();
  expect(() => loadHubSpotConnectConfig({ ...hubspot, HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET: managed.MCP_OAUTH_HUBSPOT_CLIENT_SECRET })).toThrow();
  expect(() => loadHubSpotConnectConfig({ ...hubspot, MCP_CREDENTIAL_ENCRYPTION_KEY: hubspot.HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('loads Stripe Apps OAuth with a dedicated developer restricted key and exact callback', () => {
  const developerKey = ['rk', 'test', 'fixtureOAuthKeyOnly'].join('_');
  const stripe = { STRIPE_CONNECT_OAUTH_CLIENT_ID: 'ca_TestApp', STRIPE_CONNECT_OAUTH_DEVELOPER_KEY: developerKey,
    STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    STRIPE_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/stripe/oauth/callback' };
  expect(loadStripeConnectConfig({})).toBeUndefined();
  expect(loadStripeConnectConfig(stripe)).toMatchObject({ clientId: stripe.STRIPE_CONNECT_OAUTH_CLIENT_ID, developerKey });
  expect(() => loadStripeConnectConfig({ ...stripe, STRIPE_SECRET_KEY: developerKey })).toThrow();
  expect(() => loadStripeConnectConfig({ ...stripe, STRIPE_CONNECT_OAUTH_DEVELOPER_KEY: ['sk', 'test', 'fixtureBillingKey'].join('_') })).toThrow();
  expect(() => loadStripeConnectConfig({ ...stripe, STRIPE_CONNECT_OAUTH_CALLBACK_URL: stripe.STRIPE_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadStripeConnectConfig({ ...stripe, MCP_CREDENTIAL_ENCRYPTION_KEY: stripe.STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires a separate Xero client and exact Matrix HTTPS callback', () => {
  const xero = { XERO_CONNECT_OAUTH_CLIENT_ID: 'matrix-xero-app', XERO_CONNECT_OAUTH_CLIENT_SECRET: 'xero-fixture-secret',
    XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(43),
    XERO_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/xero/oauth/callback' };
  expect(loadXeroConnectConfig({})).toBeUndefined();
  expect(loadXeroConnectConfig(xero)).toMatchObject({ clientId: xero.XERO_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadXeroConnectConfig({ ...xero, XERO_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadXeroConnectConfig({ ...xero, XERO_CONNECT_OAUTH_CALLBACK_URL: xero.XERO_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadXeroConnectConfig({ ...xero, DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: xero.XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});

it('requires a separate Zoom webhook secret and the exact callback', () => {
  const zoom = { ZOOM_CONNECT_OAUTH_CLIENT_ID: 'matrix-zoom-id', ZOOM_CONNECT_OAUTH_CLIENT_SECRET: 'zoom-secret',
    ZOOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'z'.repeat(43), ZOOM_CONNECT_WEBHOOK_SECRET: 'zoom-webhook-secret',
    ZOOM_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/zoom/oauth/callback' };
  expect(loadZoomConnectConfig({})).toBeUndefined();
  expect(loadZoomConnectConfig(zoom)).toMatchObject({ clientId: zoom.ZOOM_CONNECT_OAUTH_CLIENT_ID, webhookSecret: zoom.ZOOM_CONNECT_WEBHOOK_SECRET });
  expect(() => loadZoomConnectConfig({ ...zoom, ZOOM_CONNECT_WEBHOOK_SECRET: undefined })).toThrow();
  expect(() => loadZoomConnectConfig({ ...zoom, ZOOM_CONNECT_WEBHOOK_SECRET: zoom.ZOOM_CONNECT_OAUTH_CLIENT_SECRET })).toThrow();
  expect(() => loadZoomConnectConfig({ ...zoom, ZOOM_CONNECT_OAUTH_CALLBACK_URL: zoom.ZOOM_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
});

it('allows a signed Zoom uninstall through owner deletion admission without a browser session', async () => {
  const db = await setupProxyRoutingTest();
  const webhookSecret = 'fixture-zoom-webhook-secret';
  const revoke = vi.fn(async () => {});
  try {
    const integrationRoutes = createZoomDeauthorizationRoutes({ clientId: 'fixture-zoom', webhookSecret, revoke });
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret', integrationRoutes,
      env: { ACCOUNT_DELETION_SECRET: 'account-deletion-fixture', MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED: 'false' } });
    const endpoint = '/api/integrations/webhook/zoom/deauthorized';
    const eventTime = new Date();
    const body = JSON.stringify({ event: 'app_deauthorized', payload: { client_id: 'fixture-zoom',
      account_id: 'zoom-workspace', user_id: 'zoom-user', deauthorization_time: eventTime.toISOString() } });
    const timestamp = String(Math.floor(eventTime.getTime() / 1000));
    const signature = createHmac('sha256', webhookSecret).update(`v0:${timestamp}:${body}`).digest('hex');
    const request = (path: string, value: string) => app.request(path, { method: 'POST', body,
      headers: { ...headers, 'content-type': 'application/json', 'x-zm-request-timestamp': timestamp, 'x-zm-signature': `v0=${value}` } });
    expect((await request(endpoint, 'a'.repeat(64))).status).toBe(401);
    expect((await request(endpoint + '/extra', signature)).ok).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    expect((await request(endpoint, signature)).status).toBe(200);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('zoom:zoom-workspace:zoom-user', eventTime);
  } finally { await cleanupProxyRoutingTest(db); }
});

it('loads only the dedicated X OAuth app with the exact callback', () => {
  const x = { X_CONNECT_OAUTH_CLIENT_ID: 'matrix-x-id', X_CONNECT_OAUTH_CLIENT_SECRET: 'x-fixture-secret',
    X_CONNECT_OAUTH_CALLBACK_URL: 'https://app.matrix-os.com/api/integrations/twitter/oauth/callback',
    X_CONNECT_CREDENTIAL_ENCRYPTION_KEY: 'x'.repeat(43) };
  expect(loadXConnectConfig({})).toBeUndefined();
  expect(loadXConnectConfig(x)).toMatchObject({ clientId: x.X_CONNECT_OAUTH_CLIENT_ID });
  expect(() => loadXConnectConfig({ ...x, X_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
  expect(() => loadXConnectConfig({ ...x, X_CONNECT_OAUTH_CALLBACK_URL: x.X_CONNECT_OAUTH_CALLBACK_URL + '?' })).toThrow();
  expect(() => loadXConnectConfig({ ...x, ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: x.X_CONNECT_CREDENTIAL_ENCRYPTION_KEY })).toThrow();
});
