import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGooglePlatformPolicyRoutes } from '../../packages/gateway/src/google-data/runtime/platform-routes.js';
import { GOOGLE_POLICY_HARNESS_ID } from '../../packages/gateway/src/google-data/runtime/profile-resolution.js';
import { createAuthorityFixture } from './google-data/fixture-db.js';
import { accountId, consentInput, now, profileInput } from './google-data/fixtures.js';

// ENG-355: every selectable chat route may qualify for Gmail data, but only through an
// exact operator-reviewed profile for that route's credential kind and harness.
let db: Awaited<ReturnType<typeof createAuthorityFixture>>['db'];
const generation = '523e4567-e89b-42d3-a456-426614174000';
const routes = {
  claudeSubscription: { accessSourceId: 'owner_claude_profile', credentialKind: 'subscription', api: 'anthropic-messages',
    harnessId: 'claude-code-cli', endpoint: 'https://api.anthropic.com/v1/messages?beta=true' },
  claudeApiKey: { accessSourceId: 'owner_anthropic_key', credentialKind: 'api_key', api: 'anthropic-messages',
    harnessId: 'claude-code-cli', endpoint: 'https://api.anthropic.com/v1/messages?beta=true' },
  codexPlan: { accessSourceId: 'matrix_chatgpt_plan', credentialKind: 'subscription', api: 'openai-responses',
    harnessId: 'codex-cli', endpoint: 'https://chatgpt.com/backend-api/codex/responses' },
  hermesProfile: { accessSourceId: 'harness_profile', credentialKind: 'harness_profile', api: 'openai-completions',
    harnessId: 'hermes-agent', endpoint: 'https://openrouter.ai/api/v1/chat/completions' },
} as const;
type Route = typeof routes[keyof typeof routes];
const profileKind = (route: Route) => route.credentialKind === 'api_key' ? 'byo' : route.credentialKind;
const identity = (route: Route, overrides: Record<string, unknown> = {}) => ({ endpoint: route.endpoint, api: route.api, modelId: 'model-a',
  harnessVersion: 'reviewed-build-1', harnessId: route.harnessId,
  credential: { kind: route.credentialKind, fingerprint: 'a'.repeat(64), generation }, ...overrides });
const input = (route: Route, identityOverrides: Record<string, unknown> = {}, accessSourceId: string = route.accessSourceId) => ({
  binding: { runId: 'run_chat', runtimeHandle: `runtime_${'c'.repeat(32)}`, executionGeneration: '1', accessSourceId },
  googleAccountId: accountId, purposeId: 'mail-assistance', dataKinds: ['gmail-content'], identity: identity(route, identityOverrides) });
async function reviewed(route: Route, overrides: Record<string, unknown> = {}) {
  const value = profileInput({ endpoint: route.endpoint, credentialKind: profileKind(route), credentialGeneration: generation,
    harnessId: route.harnessId, harnessRevision: 'reviewed-build-1', ...overrides });
  value.binding.recipientChain[0]!.endpoint = route.endpoint;
  return db.repository.reviewProfile(value, 0);
}
function post(body: unknown) {
  const app = createGooglePlatformPolicyRoutes({ repository: db.repository,
    resolveRuntime: vi.fn(async () => ({ ownerId: 'owner-one', machineId: 'machine-one' })),
    ownsGmailAccount: vi.fn(async (owner: string, account: string) => owner === 'owner-one' && account === accountId), now: () => now });
  return app.request('/gmail/processing/authorize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
beforeEach(async () => { ({ db } = await createAuthorityFixture()); });
afterEach(async () => { vi.restoreAllMocks(); await db.destroy(); });

describe('chat route identities for Gmail processing', () => {
  it.each(Object.entries(routes))('qualifies %s only through its own reviewed profile and consent', async (_name, route) => {
    expect((await post(input(route))).status).toBe(403);
    const profile = await reviewed(route);
    const required = await post(input(route));
    expect(required.status).toBe(428);
    expect(JSON.stringify(await required.json())).not.toMatch(/fingerprint|credential|verified-account-map/);
    await db.repository.recordConsent(consentInput(profile.id), 0);
    const granted = await post(input(route));
    expect(granted.status).toBe(200);
    expect((await granted.json()).resolvedRoute).toMatchObject({ credentialKind: profileKind(route), harnessId: route.harnessId });
  });

  it('never lets a subscription identity use an API-key profile or the reverse', async () => {
    const byo = await reviewed(routes.claudeApiKey); await db.repository.recordConsent(consentInput(byo.id), 0);
    expect((await post(input(routes.claudeSubscription))).status).toBe(403);
    expect((await post(input(routes.claudeApiKey, { credential: { kind: 'subscription', fingerprint: 'a'.repeat(64), generation } }))).status).toBe(403);
  });

  it('denies access sources paired with the wrong credential kind', async () => {
    for (const route of Object.values(routes)) await reviewed(route);
    expect((await post(input(routes.claudeSubscription, {}, 'owner_anthropic_key'))).status).toBe(403);
    expect((await post(input(routes.claudeApiKey, {}, 'owner_claude_profile'))).status).toBe(403);
    expect((await post(input(routes.hermesProfile, {}, 'owner_claude_profile'))).status).toBe(403);
    expect((await post(input(routes.codexPlan, {}, 'harness_profile'))).status).toBe(403);
  });

  it('keeps rotating relay tokens and missing generations ineligible', async () => {
    await reviewed(routes.claudeSubscription);
    expect((await post(input(routes.claudeSubscription, { credential: { kind: 'auth_token', fingerprint: 'a'.repeat(64), generation } }))).status).toBe(403);
    expect((await post(input(routes.claudeSubscription, { credential: { kind: 'subscription', fingerprint: 'a'.repeat(64), generation: null } }))).status).toBe(403);
  });

  it('binds external harness identity and refuses a reserved broker harness id', async () => {
    await reviewed(routes.claudeSubscription);
    expect((await post(input(routes.claudeSubscription, { harnessId: 'codex-cli' }))).status).toBe(403);
    expect((await post(input(routes.claudeSubscription, { harnessVersion: 'other-build' }))).status).toBe(403);
    expect((await post(input(routes.claudeSubscription, { modelId: 'model-b' }))).status).toBe(403);
    expect((await post(input(routes.claudeSubscription, { harnessId: GOOGLE_POLICY_HARNESS_ID['anthropic-messages'] }))).status).toBe(400);
  });

  it('keeps existing broker identities without a harness id unchanged', async () => {
    const value = profileInput({ endpoint: routes.claudeApiKey.endpoint, credentialKind: 'byo', credentialGeneration: generation,
      harnessId: GOOGLE_POLICY_HARNESS_ID['anthropic-messages'], harnessRevision: 'reviewed-build-1' });
    value.binding.recipientChain[0]!.endpoint = routes.claudeApiKey.endpoint;
    const profile = await db.repository.reviewProfile(value, 0); await db.repository.recordConsent(consentInput(profile.id), 0);
    const { harnessId: _omit, ...broker } = identity(routes.claudeApiKey);
    expect((await post({ ...input(routes.claudeApiKey), identity: broker })).status).toBe(200);
    expect((await post(input(routes.claudeApiKey))).status).toBe(403);
  });
});

describe('route approval refusals', () => {
  it('reports a missing reviewed profile as route_not_approved, never as an outage', async () => {
    const response = await post(input(routes.claudeSubscription));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'route_not_approved' });
  });
  it('keeps ambiguous reviewed profiles a generic failure', async () => {
    await reviewed(routes.claudeSubscription); await reviewed(routes.claudeSubscription);
    expect((await post(input(routes.claudeSubscription))).status).toBe(503);
  });
});
