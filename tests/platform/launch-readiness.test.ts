import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { FIGMA_REST_PRESET } from '@matrix-os/contracts/figma-integration';
import { createIntegrationRoutes } from '../../packages/gateway/src/integrations/routes.js';
import { createCustomMcpRoutes } from '../../packages/gateway/src/integrations/custom-mcp/routes.js';
import * as customMcpCrypto from '../../packages/gateway/src/integrations/custom-mcp/crypto.js';
import { createFigmaOAuthManager } from '../../packages/platform/src/figma-oauth.js';
import { createFigmaPresetBroker } from '../../packages/platform/src/figma-preset-broker.js';
import { createManagedPresetRouter } from '../../packages/platform/src/managed-preset-router.js';
import { createOrgMcpPresetGate } from '../../packages/platform/src/org-mcp/preset-gate.js';
import type { Orchestrator } from '../../packages/platform/src/orchestrator.js';
import { createApp } from '../../packages/platform/src/main.js';
import {
  createLaunchReadinessService,
  createPlatformLaunchEvidenceLoader,
  type LaunchReadinessGate,
} from '../../packages/platform/src/launch-readiness.js';
import {
  insertUserMachine,
  promoteHostBundleChannel,
  upsertHostBundleRelease,
} from '../../packages/platform/src/db.js';
import { createLaunchReadinessRoutes } from '../../packages/platform/src/launch-readiness-routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

const nowIso = '2026-05-23T12:00:00.000Z';

function passingGate(id: string): LaunchReadinessGate {
  return {
    id,
    category: 'ux',
    criticality: 'release_critical',
    status: 'pass',
    owner: 'matrix',
    message: `${id} passed`,
    remediation: null,
    lastCheckedAt: nowIso,
  };
}

describe('platform/launch-readiness', () => {
  function stubOrchestrator(): Orchestrator {
    return {
      provision: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      destroy: vi.fn(),
      upgrade: vi.fn(),
      rollingRestart: vi.fn(),
      getInfo: vi.fn(),
      getImage: vi.fn(),
      listAll: vi.fn().mockReturnValue([]),
      syncStates: vi.fn(),
    } as unknown as Orchestrator;
  }

  it('marks paid beta unsafe when a release-critical gate fails', async () => {
    const service = createLaunchReadinessService({
      now: () => new Date(nowIso),
      loadEvidence: async () => ({
        promotedRelease: true,
        freshWorkspace: true,
        existingWorkspace: true,
        shellRouting: true,
        onboardingEducation: true,
        visualQa: false,
        integrations: true,
        hermesContinuity: true,
        agentExecution: true,
        codingHandoff: true,
        companyBrain: true,
        supportGrowth: true,
        adminControlSurface: true,
        entitlementGate: true,
      }),
    });

    const report = await service.getReport();

    expect(report.launchReady).toBe(false);
    expect(report.overallStatus).toBe('blocked');
    expect(report.gates.find((gate) => gate.id === 'onboarding.visual_qa')).toMatchObject({
      status: 'fail',
      owner: 'matrix',
      remediation: 'Run desktop, mobile, reduced-motion, and missing-media onboarding visual QA.',
    });
  });

  it('requires both fresh and existing workspace rehearsals before launch-ready', async () => {
    const service = createLaunchReadinessService({
      now: () => new Date(nowIso),
      loadEvidence: async () => ({
        promotedRelease: true,
        freshWorkspace: true,
        existingWorkspace: false,
        shellRouting: true,
        onboardingEducation: true,
        visualQa: true,
        integrations: true,
        hermesContinuity: true,
        agentExecution: true,
        codingHandoff: true,
        companyBrain: true,
        supportGrowth: true,
        adminControlSurface: true,
        entitlementGate: true,
      }),
    });

    const report = await service.getReport();

    expect(report.launchReady).toBe(false);
    expect(report.gates.find((gate) => gate.id === 'workspace.existing_rehearsal')).toMatchObject({
      status: 'fail',
      owner: 'operator',
      message: 'Existing workspace rehearsal has not passed.',
    });
  });

  it('returns launch-ready only when every release-critical gate passes', async () => {
    const service = createLaunchReadinessService({
      now: () => new Date(nowIso),
      loadEvidence: async () => ({
        promotedRelease: true,
        freshWorkspace: true,
        existingWorkspace: true,
        shellRouting: true,
        onboardingEducation: true,
        visualQa: true,
        integrations: true,
        hermesContinuity: true,
        agentExecution: true,
        codingHandoff: true,
        companyBrain: true,
        supportGrowth: true,
        adminControlSurface: true,
        entitlementGate: true,
      }),
    });

    await expect(service.getReport()).resolves.toMatchObject({
      launchReady: true,
      overallStatus: 'ready',
    });
  });

  it('keeps operator-owned rehearsal gates fail-closed without explicit evidence flags', async () => {
    const { db } = await createTestPlatformDb();
    try {
      await upsertHostBundleRelease(db, {
        version: 'v2026.05.23-test',
        gitCommit: 'abcdef123456',
        gitRef: 'main',
        buildTime: nowIso,
        bundleKey: 'system-bundles/v2026.05.23-test/matrix-host-bundle.tar.gz',
        checksumKey: 'system-bundles/v2026.05.23-test/matrix-host-bundle.tar.gz.sha256',
        sha256: 'a'.repeat(64),
        size: 123,
      });
      await promoteHostBundleChannel(db, 'beta', 'v2026.05.23-test', nowIso);
      await insertUserMachine(db, {
        machineId: '9f05824c-8d0a-4d83-9cb4-b312d43ff112',
        clerkUserId: 'user_123',
        handle: 'alice',
        status: 'running',
        publicIPv4: '192.0.2.1',
        provisionedAt: nowIso,
        lastSeenAt: nowIso,
      });
      await insertUserMachine(db, {
        machineId: '721c3ef8-23f6-47e4-a890-6f6dc14759d1',
        clerkUserId: 'user_456',
        handle: 'bob',
        status: 'running',
        publicIPv4: '192.0.2.2',
        provisionedAt: nowIso,
        lastSeenAt: nowIso,
      });

      const loadEvidence = createPlatformLaunchEvidenceLoader({ db, env: {} });

      await expect(loadEvidence()).resolves.toMatchObject({
        promotedRelease: true,
        freshWorkspace: false,
        existingWorkspace: false,
        shellRouting: false,
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('requires explicit active entitlement evidence before launch readiness passes', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const loadWithoutEnforcement = createPlatformLaunchEvidenceLoader({
        db,
        env: { MATRIX_LAUNCH_ENTITLEMENT_GATE: 'true' } as NodeJS.ProcessEnv,
      });
      await expect(loadWithoutEnforcement()).resolves.toMatchObject({
        entitlementGate: false,
      });

      const loadWithEnforcement = createPlatformLaunchEvidenceLoader({
        db,
        env: {
          MATRIX_LAUNCH_ENTITLEMENT_GATE: 'true',
          MATRIX_PAID_BETA_ENTITLEMENT_STATUS: 'active',
        } as NodeJS.ProcessEnv,
      });
      await expect(loadWithEnforcement()).resolves.toMatchObject({
        entitlementGate: true,
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('does not pass entitlement evidence for unrecognized enforcement statuses', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const loadEvidence = createPlatformLaunchEvidenceLoader({
        db,
        env: {
          MATRIX_LAUNCH_ENTITLEMENT_GATE: 'true',
          MATRIX_PAID_BETA_ENTITLEMENT_STATUS: 'not-real',
        } as NodeJS.ProcessEnv,
      });

      await expect(loadEvidence()).resolves.toMatchObject({
        entitlementGate: false,
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('does not pass entitlement evidence for blocking enforcement statuses', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const loadEvidence = createPlatformLaunchEvidenceLoader({
        db,
        env: {
          MATRIX_LAUNCH_ENTITLEMENT_GATE: 'true',
          MATRIX_PAID_BETA_ENTITLEMENT_STATUS: 'expired',
        } as NodeJS.ProcessEnv,
      });

      await expect(loadEvidence()).resolves.toMatchObject({
        entitlementGate: false,
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('protects the operator readiness route with the platform bearer token', async () => {
    const app = new Hono();
    const service = {
      getReport: vi.fn().mockResolvedValue({
        generatedAt: nowIso,
        launchReady: true,
        overallStatus: 'ready',
        gates: [passingGate('onboarding.visual_qa')],
      }),
    };
    app.route('/api/operator', createLaunchReadinessRoutes({
      service,
      platformSecret: 'platform-secret',
    }));

    const unauthorized = await app.request('/api/operator/launch-readiness');
    expect(unauthorized.status).toBe(401);

    const authorized = await app.request('/api/operator/launch-readiness', {
      headers: { authorization: 'Bearer platform-secret' },
    });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toMatchObject({ launchReady: true });
  });

  it('mounts the operator readiness route on the platform app', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const app = createApp({
        db,
        orchestrator: stubOrchestrator(),
        platformSecret: 'platform-secret',
      });

      const res = await app.request('/api/operator/launch-readiness', {
        headers: { authorization: 'Bearer platform-secret' },
      });

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        launchReady: false,
        overallStatus: 'blocked',
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('uses the app injected env for operator readiness evidence', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const app = createApp({
        db,
        orchestrator: stubOrchestrator(),
        platformSecret: 'platform-secret',
        env: {
          MATRIX_LAUNCH_ENTITLEMENT_GATE: 'true',
          MATRIX_PAID_BETA_ENTITLEMENT_STATUS: 'active',
        } as NodeJS.ProcessEnv,
      });

      const res = await app.request('/api/operator/launch-readiness', {
        headers: { authorization: 'Bearer platform-secret' },
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.gates.find((gate: { id: string }) => gate.id === 'entitlement.access_gate')).toMatchObject({
        status: 'pass',
      });
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  const cutover = '/api/operator/launch-readiness?check=integration-cutover';
  const headers = { authorization: 'Bearer platform-secret' };
  const revision = 'matrix-platform-00037-abc';
  const unavailable = { error: 'Launch readiness unavailable' };

  const blocked = (...reasons: string[]) => ({ ...unavailable, reasons });
  const stubRoutes = () => {
    const integrations = () => new Hono().post('/connect', c => c.text('ok')).post('/call', c => c.text('ok'));
    return { integrationRoutes: integrations(), internalIntegrationRoutes: integrations(),
      customMcpRoutes: new Hono().get('/oauth/callback', c => c.text('ok')),
      internalCustomMcpRoutes: new Hono().post('/core/call', c => c.text('ok')) };
  };
  const cutoverRuntime = () => ({
    figmaConfigured: false, registered: vi.fn((_service: string) => true),
    broker: {
      isServiceAvailable: vi.fn((_service: string) => true),
      isPostHogRestAvailable: vi.fn((_region: 'us' | 'eu') => true),
    },
  });
  async function expectCutover(app: { request: Hono['request'] }, reasons: string[]) {
    const response = await app.request(cutover, { headers });
    expect(response.status).toBe(reasons.length ? 503 : 200);
    expect(await response.json()).toEqual(reasons.length ? blocked(...reasons) : { status: 'ok', revision });
  }

  it('authenticates the candidate check before querying, and isolates it from normal readiness', async () => {
    const checkIntegrationCutover = vi.fn(async () => { throw new Error('secret account detail'); });
    const service = { getReport: vi.fn().mockResolvedValue({ launchReady: false }) };
    const app = createLaunchReadinessRoutes({ service, platformSecret: 'platform-secret', revision, checkIntegrationCutover });
    const path = '/launch-readiness?check=integration-cutover';
    for (const authorization of [undefined, 'Bearer wrong', 'platform-secret']) {
      const denied = await app.request(path, authorization ? { headers: { authorization } } : {});
      expect(denied.status).toBe(401);
      expect(await denied.json()).toEqual({ error: 'Unauthorized' });
    }
    const unconfigured = createLaunchReadinessRoutes({ service, platformSecret: '', revision, checkIntegrationCutover });
    expect(await (await unconfigured.request(path, { headers })).json()).toEqual({ error: 'Platform admin not configured' });
    expect((await app.request('/launch-readiness', { headers })).status).toBe(200);
    for (const other of ['?check=other', '?check=integration-cutover&check=integration-cutover']) {
      const response = await app.request(`/launch-readiness${other}`, { headers });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(unavailable);
    }
    expect(checkIntegrationCutover).not.toHaveBeenCalled();
    const failed = await app.request(path, { headers });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual(unavailable);
    expect(checkIntegrationCutover).toHaveBeenCalledOnce();
    expect(service.getReport).toHaveBeenCalledOnce();
    for (const bad of [undefined, 'bad/secret', 'x'.repeat(64), 'candidate-']) {
      const invalid = createLaunchReadinessRoutes({
        service, platformSecret: 'platform-secret', revision: bad, checkIntegrationCutover: async () => ({ ready: true, reasons: [] }),
      });
      const response = await invalid.request(path, { headers });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(blocked('revision_unavailable'));
    }
  });

  it('returns and logs only listed reason codes, and never passes with a reason or a malformed result', async () => {
    const service = { getReport: vi.fn() };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const respond = (result: unknown) => createLaunchReadinessRoutes({ service, platformSecret: 'platform-secret', revision,
        checkIntegrationCutover: async () => result as never }).request('/launch-readiness?check=integration-cutover', { headers });
      const filtered = await respond({ ready: false,
        reasons: ['figma_client_not_configured', 'user_2private', 'x'.repeat(5000), 'figma_client_not_configured'] });
      expect(filtered.status).toBe(503);
      expect(await filtered.json()).toEqual(blocked('figma_client_not_configured'));
      expect(errors).toHaveBeenCalledWith('[launch-readiness] Integration cutover not ready:', 'figma_client_not_configured');
      for (const [result, body] of [
        [{ ready: true, reasons: ['routes_not_mounted'] }, blocked('routes_not_mounted')],
        [{ ready: false, reasons: [] }, unavailable],
        [{ ready: true, reasons: ['user_2private'] }, unavailable],
        [{ ready: 'true', reasons: [] }, unavailable],
        [{ ready: false, reasons: Array(100).fill('routes_not_mounted') }, unavailable],
        [true, unavailable],
        [undefined, unavailable],
      ] as const) {
        const response = await respond(result);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual(body);
      }
      expect(JSON.stringify(errors.mock.calls)).not.toContain('user_2private');
    } finally {
      errors.mockRestore();
    }
  });

  it('names each missing native replacement, and refuses unreadable installation state', async () => {
    const { db } = await createTestPlatformDb();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const base = { db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
        env: { K_REVISION: revision } as NodeJS.ProcessEnv };
      const runtime = cutoverRuntime();
      runtime.broker.isServiceAvailable.mockImplementation((service: string) => service === 'figma');
      const app = createApp({ ...base, integrationCutover: runtime, ...stubRoutes() });
      await expectCutover(createApp(base), []);
      await sql`CREATE TABLE connected_services(service text, status text, pipedream_account_id text)`.execute(db.executor);
      await sql`INSERT INTO connected_services VALUES ('figma','revoked','old'),('posthog','active',''),('other','active','x')`.execute(db.executor);
      await expectCutover(app, []);
      await sql`INSERT INTO connected_services VALUES ('posthog','active',' ')`.execute(db.executor);
      await expectCutover(app, ['posthog_sign_in_unavailable']);
      await sql`INSERT INTO connected_services VALUES ('posthog','expired','private-legacy-id')`.execute(db.executor);
      await expectCutover(app, ['posthog_sign_in_unavailable']);
      runtime.broker.isServiceAvailable.mockReturnValue(true);
      await expectCutover(createApp({ ...base, integrationCutover: runtime }), ['routes_not_mounted']);
      await expectCutover(createApp({ ...base, ...stubRoutes() }), ['runtime_not_started']);
      await expectCutover(createApp(base), ['runtime_not_started', 'routes_not_mounted']);
      runtime.registered.mockReturnValueOnce(false);
      await expectCutover(app, ['posthog_sign_in_unavailable']);
      await expectCutover(app, []);
      await sql`INSERT INTO connected_services VALUES ('figma','active','private-figma-id')`.execute(db.executor);
      await expectCutover(app, ['figma_client_not_configured']);
      runtime.figmaConfigured = true;
      await expectCutover(app, []);
      runtime.broker.isServiceAvailable.mockImplementation((service: string) => service !== 'figma');
      await expectCutover(app, ['figma_unavailable']);
      runtime.broker.isServiceAvailable.mockReturnValue(true);
      await sql`ALTER TABLE connected_services RENAME COLUMN status TO unreadable`.execute(db.executor);
      await expectCutover(app, ['installation_state_unreadable']);
      expect(JSON.stringify(errors.mock.calls)).not.toMatch(/private-(legacy|figma)-id|does not exist/);
    } finally {
      errors.mockRestore();
      await destroyTestPlatformDb(db);
    }
  });

  it('requires only previously activated grants, including an expired regional authorization', async () => {
    const { db } = await createTestPlatformDb();
    try {
      await sql`CREATE TABLE custom_mcp_servers(preset_id text, status text, discovered_at timestamptz)`.execute(db.executor);
      await sql`INSERT INTO custom_mcp_servers VALUES ('posthog_rest_eu','auth_required',NULL),('figma_rest','pending',NULL)`.execute(db.executor);
      const runtime = cutoverRuntime();
      runtime.broker.isServiceAvailable.mockReturnValue(false);
      runtime.broker.isPostHogRestAvailable.mockReturnValue(false);
      const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
        env: { K_REVISION: revision } as NodeJS.ProcessEnv, integrationCutover: runtime, ...stubRoutes() });
      await expectCutover(app, []);
      await sql`INSERT INTO custom_mcp_servers VALUES ('posthog_oauth','ready',now())`.execute(db.executor);
      await expectCutover(app, ['posthog_sign_in_unavailable']);
      runtime.broker.isServiceAvailable.mockReturnValue(true);
      await expectCutover(app, []);
      await sql`INSERT INTO custom_mcp_servers VALUES ('posthog_rest_us','action_required',now())`.execute(db.executor);
      await expectCutover(app, ['posthog_us_not_configured']);
      runtime.broker.isPostHogRestAvailable.mockImplementation(region => region === 'us');
      await expectCutover(app, []);
      await sql`UPDATE custom_mcp_servers SET discovered_at = now() WHERE preset_id = 'posthog_rest_eu'`.execute(db.executor);
      await expectCutover(app, ['posthog_eu_not_configured']);
      runtime.broker.isPostHogRestAvailable.mockReturnValue(true);
      await expectCutover(app, []);
      await sql`UPDATE custom_mcp_servers SET discovered_at = now(), status = 'disabled' WHERE preset_id = 'figma_rest'`.execute(db.executor);
      await expectCutover(app, ['figma_client_not_configured']);
      runtime.figmaConfigured = true;
      await expectCutover(app, []);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('reports every blocking condition at once, without row data', async () => {
    const { db } = await createTestPlatformDb();
    try {
      await sql`CREATE TABLE custom_mcp_servers(preset_id text, status text, discovered_at timestamptz, user_id text)`.execute(db.executor);
      await sql`INSERT INTO custom_mcp_servers VALUES ('figma_rest','ready',now(),'user_private_owner'),
        ('posthog_oauth','ready',now(),'user_private_owner'),('posthog_rest_us','ready',now(),'user_private_owner'),
        ('posthog_rest_eu','ready',now(),'user_private_owner')`.execute(db.executor);
      const runtime = cutoverRuntime();
      runtime.registered.mockReturnValue(false);
      runtime.broker.isServiceAvailable.mockReturnValue(false);
      runtime.broker.isPostHogRestAvailable.mockReturnValue(false);
      const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
        env: { K_REVISION: revision } as NodeJS.ProcessEnv, integrationCutover: runtime });
      const response = await app.request(cutover, { headers });
      const text = await response.text();
      expect(response.status).toBe(503);
      expect(JSON.parse(text)).toEqual(blocked('routes_not_mounted', 'figma_client_not_configured', 'figma_unavailable',
        'posthog_sign_in_unavailable', 'posthog_us_not_configured', 'posthog_eu_not_configured'));
      expect(text).not.toMatch(/user_private_owner|figma_rest|posthog_oauth|ready/);
      expect((await createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
        env: { K_REVISION: revision } as NodeJS.ProcessEnv }).request(cutover, { headers })).status).toBe(503);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('finds every required route from the real route factories, so a missing Figma client is the only blocker', async () => {
    const { db } = await createTestPlatformDb();
    try {
      const resolveUserId = async () => null;
      const integrations = () => createIntegrationRoutes({ db: {} as never, webhookSecret: '', resolveUserId, mcpPresetBroker: {} as never });
      // Mounted as platform startup mounts them: an owner callback guard in front of the public routes, Core tools on the internal ones.
      const customMcpRoutes = new Hono();
      customMcpRoutes.use('/oauth/callback', async (_c, next) => next());
      customMcpRoutes.route('/', createCustomMcpRoutes({ broker: {} as never, resolveUserId }));
      const internalCustomMcpRoutes = createCustomMcpRoutes({ broker: {} as never, resolveUserId, allowToolCalls: true, core: {} as never });
      const app = (clientId?: string) => {
        const figmaOAuth = createFigmaOAuthManager({ db: {} as never, encryptionKey: randomBytes(32), credentialCrypto: customMcpCrypto as never,
          clientId, clientSecret: clientId && 'figmasecretfixture', redirectUri: 'https://app.example.com/api/mcp-servers/oauth/callback' });
        const gate = createOrgMcpPresetGate({ policy: { evaluate: async () => true } as never, resolveActorId: async () => 'user_owner' });
        const managedPresets = { figma: gate.governPresetBroker(createFigmaPresetBroker({ db: {} as never, oauth: figmaOAuth }), FIGMA_REST_PRESET.url) };
        return createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
          env: { K_REVISION: revision } as NodeJS.ProcessEnv, integrationRoutes: integrations(), internalIntegrationRoutes: integrations(),
          customMcpRoutes, internalCustomMcpRoutes, integrationCutover: { broker: createManagedPresetRouter(managedPresets),
            figmaConfigured: figmaOAuth.configured, registered: serviceId => Object.hasOwn(managedPresets, serviceId) } });
      };
      const unconfigured = app();
      const routes = new Set(unconfigured.routes.map(route => `${route.method} ${route.path}`));
      expect(['GET /api/mcp-servers/oauth/callback', 'POST /internal/containers/:handle/mcp-servers/core/call',
        'POST /api/integrations/connect', 'POST /api/integrations/call',
        'POST /internal/containers/:handle/integrations/connect', 'POST /internal/containers/:handle/integrations/call']
        .filter(route => !routes.has(route))).toEqual([]);
      await sql`CREATE TABLE connected_services(service text, status text, pipedream_account_id text)`.execute(db.executor);
      await sql`INSERT INTO connected_services VALUES ('figma','active','legacy-account')`.execute(db.executor);
      await expectCutover(unconfigured, ['figma_client_not_configured']);
      await expectCutover(app('figmaclientfixture'), []);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it('returns generic route errors when readiness aggregation fails', async () => {
    const app = new Hono();
    app.route('/api/operator', createLaunchReadinessRoutes({
      service: {
        getReport: vi.fn().mockRejectedValue(new Error('database password leaked')),
      },
      platformSecret: 'platform-secret',
    }));

    const res = await app.request('/api/operator/launch-readiness', {
      headers: { authorization: 'Bearer platform-secret' },
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Launch readiness unavailable' });
  });
});
