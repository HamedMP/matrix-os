import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRabbitTemplateTransferClient } from '@matrix-os/client';
import { createApiClient } from '@desktop/renderer/src/lib/api';
import { createDesktopRabbitTemplateTransferClient } from '@desktop/renderer/src/lib/rabbit-template-transfer';
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from '@desktop/shared/request-session';
import {
  canonicalRabbitTemplateJson, HatchDraftListResponseSchema, HatchDraftResponseSchema, RABBIT_TEMPLATE_LINK_PREFIX,
  RABBIT_TEMPLATE_SESSION_HEADER, RabbitProfileResponseSchema, RabbitTemplatePublishResponseSchema,
  RabbitTemplateVersionSchema, type RabbitTemplateLink,
} from '@matrix-os/contracts/rabbits';
import { authMiddleware } from '../../../packages/gateway/src/auth.js';
import { createAppOsDispatch } from '../../../packages/gateway/src/app-os/dispatch.js';
import { createAppOsOwnerResolver } from '../../../packages/gateway/src/app-os/owner.js';
import { createGatewayHostFeatureGate } from '../../../packages/gateway/src/public-api/feature-gate.js';
import { createOperationHandlerLookup } from '../../../packages/gateway/src/public-api/operation-handlers.js';
import { createPublicApiRoutes } from '../../../packages/gateway/src/public-api/routes.js';
import { requireRequestPrincipal } from '../../../packages/gateway/src/request-principal.js';
import { createClerkAuth } from '../../../packages/platform/src/clerk-auth.js';
import { createPlatformCollaboration } from '../../../packages/platform/src/collaboration/wiring.js';
import type { CollaborationPlatformDatabase } from '../../../packages/platform/src/collaboration/database.js';
import { ensurePlatformUser, insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { createApp } from '../../../packages/platform/src/main.js';
import type { OrganizationPlatformDatabase } from '../../../packages/platform/src/organizations/database.js';
import { createPlatformOrganizations } from '../../../packages/platform/src/organizations/wiring.js';
import { buildPlatformSyncVerificationToken, buildRuntimeAuthToken } from '../../../packages/platform/src/platform-token.js';
import { issueSyncJwt } from '../../../packages/platform/src/sync-jwt.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../../platform/platform-db-test-helper.js';
import { stubOrchestrator } from '../../platform/proxy-routing-test-utils.js';
import { createRabbitHarness, FLAGS_ON, OWNER, OTHER } from './support.js';
import { RECIPIENT_MACHINE, SOURCE_MACHINE } from './template-support.js';
import { createShellRabbitTemplateTransferClient } from '../../../shell/src/lib/rabbit-template-transfer';

const secret = 'fixture-only-opaque-store-and-proof-platform-secret';
const jwtSecret = 'fixture-only-clerk-device-session-signing-secret';
const teamId = 'org_composed_templates';
const otherTeam = 'org_other_templates';
const outsideOwner = 'user_composed_outside';
const baseMachine = { status: 'running' as const, runtimeTokenEpoch: 5, imageVersion: 'dev', serverType: 'cpx22' };
const publisher = { ...baseMachine, handle: 'rabbit-publisher', runtimeSlot: 'source-slot', machineId: SOURCE_MACHINE,
  clerkUserId: OWNER, publicIPv4: '203.0.113.20', hetznerServerId: 105 };
const recipient = { ...baseMachine, handle: 'rabbit-recipient', runtimeSlot: 'recipient-slot', machineId: RECIPIENT_MACHINE,
  clerkUserId: OTHER, publicIPv4: '203.0.113.21', hetznerServerId: 106 };
const outside = { ...baseMachine, handle: 'rabbit-outside', runtimeSlot: 'other-slot', machineId: '5b64900f-0693-4f25-8259-7157ce020dad',
  clerkUserId: outsideOwner, publicIPv4: '203.0.113.22', hetznerServerId: 107 };
type Runtime = typeof publisher;
type Session = NonNullable<ReturnType<typeof createApp>>;
const importPath = '/api/rabbits/templates/import-link';
const inventoryPath = '/api/store/v2/rabbit-templates/links';
const fakeOrigin = 'https://platform.fixture.invalid';
const headersFor = (id: string) => ({ host: 'app.matrix-os.com', authorization: `Bearer fixture-session-${id}` });
const jsonPost = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('mounted platform session proof, Store and Rabbit draft writer', () => {
  let db: PlatformDB;
  let app: Session;
  let rabbitId: string;
  let collaboration: Awaited<ReturnType<typeof createPlatformCollaboration>>;
  let organizations: Awaited<ReturnType<typeof createPlatformOrganizations>>;
  let restoreProxy: (() => void) | undefined;
  let closePublicApi: (() => Promise<void>) | undefined;
  let browserCookieOwner: string | undefined;
  const runtimes: Awaited<ReturnType<typeof createRabbitHarness>>[] = [];
  const gateways = new Map<string, Hono>();
  const relay: Array<{ path: string; slot: string | null; status: number }> = [];
  let verifyWrongSlot = false;

  async function setTeam(id: string, actors: string[], revision: number) {
    await organizations.repository.reconcileOrganization({
      organization: { organizationId: id, slug: id, name: 'Template fixture', aiSubmission: 'members', sourceUpdatedAt: new Date(revision) },
      members: actors.map(actorId => ({ actorId, membershipId: `orgmem_${actorId}`, role: 'org:member', sourceUpdatedAt: new Date(revision) })),
    }, new Date());
  }

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_JWT_SECRET', jwtSecret);
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    const auth = { resolveActor: async () => null, authenticateRuntime: async () => null };
    organizations = await createPlatformOrganizations({
      db: db.kysely as unknown as Kysely<OrganizationPlatformDatabase>, ...auth, startTimers: false,
      upstream: { listMembers: async () => { throw new Error('Membership fixture already projected'); } },
    });
    collaboration = await createPlatformCollaboration({
      db: db.kysely as unknown as Kysely<CollaborationPlatformDatabase>, ...auth, organizations,
      resolveParticipant: async () => null, resolveInvitationIdentifier: async () => null,
    });
    await setTeam(teamId, [OWNER, OTHER], 1_000);
    await setTeam(otherTeam, [outsideOwner], 1_000);

    const relayFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(fakeOrigin);
      if (verifyWrongSlot && url.pathname.endsWith('/rabbit-template-sessions/verify')) {
        url.searchParams.set('runtimeSlot', publisher.runtimeSlot);
      }
      const response = await app.request(new Request(url, init));
      relay.push({ path: url.pathname, slot: url.searchParams.get('runtimeSlot'), status: response.status });
      return response;
    };
    for (const machine of [publisher, recipient, outside]) {
      await ensurePlatformUser(db, { clerkId: machine.clerkUserId, handle: machine.handle, displayName: machine.handle,
        email: `${machine.handle}@example.test`, containerId: `clerk:${machine.clerkUserId}` });
      await insertUserMachine(db, { ...machine, provisionedAt: new Date().toISOString() });
      const runtimeAuth = buildRuntimeAuthToken(machine, secret);
      const harness = await createRabbitHarness({
        env: {
          ...FLAGS_ON, MATRIX_USER_ID: machine.clerkUserId, MATRIX_HANDLE: machine.handle,
          MATRIX_RUNTIME_SLOT: machine.runtimeSlot, MATRIX_MACHINE_ID: machine.machineId,
          PLATFORM_INTERNAL_URL: fakeOrigin, MATRIX_SYNC_RUNTIME_TOKEN: buildPlatformSyncVerificationToken(machine, secret, machine.runtimeTokenEpoch),
        },
        getPrincipal: requireRequestPrincipal, templateStoreFetch: relayFetch,
      });
      runtimes.push(harness);
      const gateway = new Hono();
      gateway.use('*', authMiddleware(runtimeAuth));
      gateway.get('/api/system/info', (c) => c.json({ runtime: {
        handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
      } }));
      if (machine === recipient) {
        harness.rabbits.registerOperations();
        const env = { MATRIX_FLAGS: 'studio_v2,studio_v2_api,studio_v2_rabbits', MATRIX_USER_ID: machine.clerkUserId };
        const gate = createGatewayHostFeatureGate(env);
        const api = createPublicApiRoutes({
          dispatch: createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler: createOperationHandlerLookup(gate) }),
          gate, runtimeSlot: machine.runtimeSlot, resolveOwner: createAppOsOwnerResolver(env),
        });
        gateway.route('/api/v1', api.routes);
        closePublicApi = api.closeStreams;
      }
      gateway.route('/', harness.rabbits.routes);
      gateways.set(machine.publicIPv4, gateway);
    }
    app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: secret, collaboration,
      env: { PLATFORM_JWT_SECRET: jwtSecret, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from('fixture.clerk.invalid$').toString('base64')}` },
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        const owner = [publisher, recipient, outside].find(candidate => token === `fixture-session-${candidate.clerkUserId}`);
        if (!owner) throw new Error('Unknown fixture session');
        return { sub: owner.clerkUserId, sid: `sess_fixture_${owner.clerkUserId}`, exp: Math.floor(Date.now() / 1000) + 60 };
      } }),
    });
    // The test replaces sockets only. Both real HTTP apps see the exact request produced by the other.
    const proxyFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const target = new URL(String(input));
      if (target.host === 'app.matrix-os.com' && browserCookieOwner) {
        const headers = new Headers(init?.headers);
        headers.set('host', target.host);
        if (init?.method === 'POST') headers.set('origin', target.origin);
        if (init?.credentials !== 'omit') headers.set('cookie', `__session=fixture-session-${browserCookieOwner}`);
        return app.request(new Request(target, { ...init, headers }));
      }
      const gateway = gateways.get(target.hostname);
      if (!gateway) throw new Error('Unexpected non-fixture proxy destination');
      return gateway.request(new Request(target, init));
    });
    restoreProxy = () => proxyFetch.mockRestore();
    ({ id: rabbitId } = await runtimes[0]!.createAgent(OWNER, 'Pixel', 1));
    const profilePath = `/api/rabbits/${rabbitId}/profile`;
    const profile = RabbitProfileResponseSchema.parse(await (await routed(publisher, profilePath)).json()).profile;
    const updated = await routed(publisher, `/api/rabbits/${rabbitId}`, {
      ...jsonPost({ baseRevision: profile.revision, purpose: 'Check CI using personal@example.com', workIdentity: { email: 'personal@example.com' } }),
      method: 'PATCH',
    });
    expect(updated.status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    restoreProxy?.();
    await closePublicApi?.();
    await app?.shutdownStore();
    await app?.shutdownPostHog();
    await collaboration?.shutdown();
    await Promise.all(runtimes.map(harness => harness.close()));
    if (db) await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
  });

  function routed(machine: Runtime, target: string, init?: RequestInit, token = headersFor(machine.clerkUserId).authorization) {
    const headers = new Headers(init?.headers);
    headers.set('host', 'app.matrix-os.com');
    if (token) headers.set('authorization', token);
    return app.request(`/vm/${machine.handle}/~runtime/${machine.runtimeSlot}${target}`, { ...init, headers });
  }

  const publishPath = () => `/api/rabbits/${rabbitId}/template/publish`;
  async function publish(id: string, settings: object = {}): Promise<RabbitTemplateLink> {
    const response = await routed(publisher, publishPath(), jsonPost({ clientRequestId: id, audience: { kind: 'public' }, ...settings }));
    expect(response.status).toBe(201);
    return RabbitTemplatePublishResponseSchema.parse(await response.json()).link;
  }

  function importLink(machine: Runtime, slug: string, id: string, token?: string) {
    return routed(machine, importPath, jsonPost({ url: `${RABBIT_TEMPLATE_LINK_PREFIX}${slug}`, clientRequestId: id }), token);
  }

  async function draftIds(machine: Runtime) {
    const response = await routed(machine, '/api/rabbits/drafts');
    expect(response.status).toBe(200);
    return HatchDraftListResponseSchema.parse(await response.json()).drafts.map(row => row.draftId);
  }

  async function rejectLink(response: Response) {
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'not_found' });
  }

  it('proxies the actual session mint, Store publish and resolve, then writes only the selected account draft', async () => {
    const exported = await routed(publisher, `/api/rabbits/${rabbitId}/template`);
    expect(exported.status).toBe(200);
    const version = RabbitTemplateVersionSchema.parse(await exported.json());
    expect(version.template.character.purpose).not.toContain('personal@example.com');

    const signed = await publish('req_public_signed');
    const unsigned = await publish('req_public_unsigned', { requireSignIn: false, expiresAt: null });
    expect(signed).toMatchObject({ version, requireSignIn: true });
    expect(unsigned).toMatchObject({ version, requireSignIn: false });
    expect(signed.slug).not.toBe(unsigned.slug);

    const created = await importLink(recipient, signed.slug, 'req_import_signed');
    expect(created.status).toBe(201);
    const { draft } = HatchDraftResponseSchema.parse(await created.json());
    expect(draft).toMatchObject({ source: 'import', payload: { name: 'Pixel', autonomy: 'ask_risky' } });
    const retry = await importLink(recipient, signed.slug, 'req_import_signed');
    expect(retry.status).toBe(200);
    expect(HatchDraftResponseSchema.parse(await retry.json()).draft.draftId).toBe(draft.draftId);

    const device = await issueSyncJwt({ secret: jwtSecret, clerkUserId: recipient.clerkUserId, handle: recipient.handle,
      gatewayUrl: 'https://app.matrix-os.com', runtimeSlot: recipient.runtimeSlot, expiresInSec: 300,
      sessionProvenance: 'clerk-device', client: 'matrix-os-desktop', verified_human_device: true });
    const nativeRetry = await importLink(recipient, signed.slug, 'req_import_signed', `Bearer ${device.token}`);
    expect(nativeRetry.status).toBe(200);
    expect(HatchDraftResponseSchema.parse(await nativeRetry.json()).draft.draftId).toBe(draft.draftId);

    expect((await importLink(recipient, unsigned.slug, 'req_import_unsigned')).status).toBe(201);
    expect(await draftIds(publisher)).toEqual([]);
    expect(await draftIds(recipient)).toHaveLength(2);
    expect(relay).toEqual(expect.arrayContaining([
      { path: `/internal/containers/${publisher.handle}/rabbit-template-sessions/verify`, slot: publisher.runtimeSlot, status: 200 },
      { path: `/internal/containers/${publisher.handle}/store/rabbit-templates/publish`, slot: publisher.runtimeSlot, status: 201 },
      { path: `/internal/containers/${recipient.handle}/rabbit-template-sessions/verify`, slot: recipient.runtimeSlot, status: 200 },
      { path: `/internal/containers/${recipient.handle}/store/rabbit-templates/resolve`, slot: recipient.runtimeSlot, status: 200 },
    ]));
  });

  it('denies a former member, another team, unsigned access and service or misbound proof without writing', async () => {
    const audience = { kind: 'team', organizationId: teamId };
    const link = await publish('req_team_signed', { audience });
    const deniedPublish = await routed(publisher, publishPath(), jsonPost({
      clientRequestId: 'req_publish_to_other_team', audience: { kind: 'team', organizationId: otherTeam },
    }));
    await rejectLink(deniedPublish);
    const current = await importLink(recipient, link.slug, 'req_import_current_member');
    expect(current.status).toBe(201);
    const original = await draftIds(recipient);
    await rejectLink(await importLink(outside, link.slug, 'req_import_wrong_team'));
    const beforeUnsigned = relay.length;
    const unverified = await importLink(recipient, link.slug, 'req_import_no_session', '');
    expect(unverified.status).toBe(401);
    expect(await unverified.json()).toEqual({ error: 'Unauthorized' });
    const unsignedClient = createRabbitTemplateTransferClient((path, init) => routed(recipient, path, init, ''));
    await expect(unsignedClient.importLink({
      clientRequestId: 'req_adapter_no_session', url: `${RABBIT_TEMPLATE_LINK_PREFIX}${link.slug}`,
    })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(relay).toHaveLength(beforeUnsigned);

    const service = await issueSyncJwt({ secret: jwtSecret, clerkUserId: recipient.clerkUserId, handle: recipient.handle,
      gatewayUrl: 'https://app.matrix-os.com', runtimeSlot: recipient.runtimeSlot, expiresInSec: 300 });
    const serviceResponse = await routed(recipient, importPath, {
      ...jsonPost({ url: `${RABBIT_TEMPLATE_LINK_PREFIX}${link.slug}`, clientRequestId: 'req_import_service' }),
      headers: { 'content-type': 'application/json', [RABBIT_TEMPLATE_SESSION_HEADER]: 'client-supplied' },
    }, `Bearer ${service.token}`);
    expect(serviceResponse.status).toBe(403);
    verifyWrongSlot = true;
    try {
      expect((await importLink(recipient, link.slug, 'req_import_misbound_slot')).status).toBe(403);
    } finally { verifyWrongSlot = false; }

    await setTeam(teamId, [OWNER], 2_000);
    await rejectLink(await importLink(recipient, link.slug, 'req_import_current_member'));
    await rejectLink(await importLink(recipient, link.slug, 'req_import_former_member'));
    expect(await draftIds(recipient)).toEqual(original);
    expect(await draftIds(outside)).toEqual([]);
  });

  it('re-resolves after preview and enforces owner revocation and expiry before writing', async () => {
    const link = await publish('req_revoke_composed');
    const preview = await app.request(`/internal/containers/${recipient.handle}/store/rabbit-templates/resolve?runtimeSlot=${recipient.runtimeSlot}`, {
      ...jsonPost({ slug: link.slug, runtimeSlot: recipient.runtimeSlot }),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${buildPlatformSyncVerificationToken(recipient, secret, recipient.runtimeTokenEpoch)}` },
    });
    expect(preview.status).toBe(200);

    const before = await draftIds(recipient);
    const list = await app.request(inventoryPath, { headers: headersFor(OWNER) });
    expect(list.status).toBe(200);
    expect((await list.json()).links).toContainEqual(expect.objectContaining({ id: link.slug, kind: 'rabbit_template' }));
    const revokePath = `${inventoryPath}/${link.slug}`;
    expect((await app.request(revokePath, { method: 'DELETE', headers: headersFor(OTHER) })).status).toBe(404);
    expect((await app.request(revokePath, { method: 'DELETE', headers: headersFor(OWNER) })).status).toBe(204);
    await rejectLink(await importLink(recipient, link.slug, 'req_import_revoked'));

    const expiry = new Date(Date.now() + 3500);
    const expiring = await publish('req_expires_composed', { expiresAt: expiry.toISOString() });
    await delay(Math.max(0, expiry.getTime() - Date.now() + 25));
    await rejectLink(await importLink(recipient, expiring.slug, 'req_import_expired'));
    expect(await draftIds(recipient)).toEqual(before);
  });

  it('uses the typed REST client from export and publish to the pinned destination drafts', async () => {
    const source = createRabbitTemplateTransferClient((path, init) => routed(publisher, path, init));
    const destination = createRabbitTemplateTransferClient((path, init) => routed(recipient, path, init));
    const before = await draftIds(recipient);
    const version = await source.exportTemplate(rabbitId);
    const link = await source.publish(rabbitId, { clientRequestId: 'req_adapter_publish', audience: { kind: 'public' } });
    expect(link.version).toEqual(version);

    const file = new Blob([`  ${canonicalRabbitTemplateJson(version.template)}\r\n`]);
    const fileInput = { clientRequestId: 'req_adapter_file_import', file };
    const fileDraft = await destination.importFile(fileInput);
    const device = await issueSyncJwt({ secret: jwtSecret, clerkUserId: recipient.clerkUserId, handle: recipient.handle,
      gatewayUrl: 'https://app.matrix-os.com', runtimeSlot: recipient.runtimeSlot, expiresInSec: 300,
      sessionProvenance: 'clerk-device', client: 'matrix-os-desktop', verified_human_device: true });
    const requestSession = { authGeneration: 7, runtimeSlot: recipient.runtimeSlot };
    const nativeApi = createApiClient({
      baseUrl: 'https://app.matrix-os.com',
      getRuntimeSlot: () => publisher.runtimeSlot,
      fetchFn: async (target, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(requestSession));
        headers.delete(DESKTOP_REQUEST_SESSION_HEADER);
        headers.set('host', new URL(target).host);
        headers.set('authorization', `Bearer ${device.token}`);
        return app.request(target, { ...init, headers });
      },
    });
    const nativeDestination = createDesktopRabbitTemplateTransferClient(nativeApi, requestSession);
    expect(await nativeDestination.importFile(fileInput)).toEqual(fileDraft);

    const linkInput = { clientRequestId: 'req_adapter_link_import', url: `${RABBIT_TEMPLATE_LINK_PREFIX}${link.slug}` };
    const linkDraft = await destination.importLink(linkInput);
    expect(await destination.importLink(linkInput)).toEqual(linkDraft);
    expect(linkDraft.draftId).not.toBe(fileDraft.draftId);
    for (const draft of [linkDraft, fileDraft]) {
      const target = `/api/rabbits/drafts/${draft.draftId}`;
      expect(HatchDraftResponseSchema.parse(await (await routed(recipient, target)).json()).draft).toEqual(draft);
      expect((await routed(publisher, target)).status).toBe(404);
    }

    const revokePath = `${inventoryPath}/${link.slug}`;
    expect((await app.request(revokePath, { method: 'DELETE', headers: headersFor(OWNER) })).status).toBe(204);
    await expect(destination.importLink(linkInput)).rejects.toMatchObject({ code: 'not_found' });
    expect(await draftIds(recipient)).toHaveLength(before.length + 2);
    expect(await draftIds(publisher)).toEqual([]);
  });

  it('keeps the Web import, exact draft read and revision write on the authenticated recipient after the browser cookie switches', async () => {
    const link = await publish('req_bound_browser_publish');
    const profile = await runtimes[1]!.createAgent(recipient.clerkUserId, 'Recipient profile', 3);
    const before = await draftIds(recipient);
    const otherBefore = await draftIds(outside);
    const gatewayUrl = `https://app.matrix-os.com/vm/${recipient.handle}/~runtime/${recipient.runtimeSlot}`;
    const lifetime = new AbortController();
    browserCookieOwner = recipient.clerkUserId;
    vi.stubGlobal('window', { location: new URL(gatewayUrl) });
    try {
      const { transfer, rabbits } = await createShellRabbitTemplateTransferClient({
        gatewayUrl, ownerId: recipient.clerkUserId, isCurrent: () => true, signal: lifetime.signal,
        session: { key: 'captured-recipient', isCurrent: () => true, token: async () => `fixture-session-${recipient.clerkUserId}` },
      });
      browserCookieOwner = outside.clerkUserId;
      const draft = await transfer.importLink({ clientRequestId: 'req_bound_browser_import', url: `${RABBIT_TEMPLATE_LINK_PREFIX}${link.slug}` });
      expect((await rabbits.drafts.get({ draftId: draft.draftId })).draft).toEqual(draft);
      const patch = { baseRevision: draft.revision, step: 'personality' as const };
      const result = await rabbits.drafts.update({ draftId: draft.draftId, patch });
      expect(result.draft).toMatchObject({ draftId: draft.draftId, step: 'personality', revision: draft.revision + 1 });
      await expect(rabbits.drafts.update({ draftId: draft.draftId, patch })).rejects.toMatchObject({ code: 'conflict' });
      const { events } = await rabbits.life_events.list({ rabbitId: profile.id });
      expect(events.map((event) => event.kind)).toEqual(["hatched"]);
      expect(await draftIds(recipient)).toHaveLength(before.length + 1);
      expect(await draftIds(outside)).toEqual(otherBefore);
    } finally {
      lifetime.abort();
      browserCookieOwner = undefined;
      vi.unstubAllGlobals();
    }
  });
});
