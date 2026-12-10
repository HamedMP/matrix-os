import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ShareLinkSchema } from '@matrix-os/contracts';
import {
  canonicalRabbitTemplateJson, RabbitTemplatePublishResponseSchema, RabbitTemplateResolveResponseSchema, RabbitTemplateV1Schema,
} from '@matrix-os/contracts/rabbits';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { exportOwnerPlatformData } from '../../../packages/platform/src/account-deletion/export.js';
import { AccountDeletionRepository } from '../../../packages/platform/src/account-deletion/repository.js';
import { ensurePlatformUser, getPlatformUserByClerkId, insertUserMachine, type PlatformDatabase, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { mountMatrixStore } from '../../../packages/platform/src/store/mount.js';
import { runPlatformStartupMigrations } from '../../../packages/platform/src/database/run-migrations.js';
import { wrapPlatformDb } from '../../../packages/platform/src/database/transaction-scope.js';
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from '../../../packages/platform/src/organizations/database.js';
import { createOrganizationMembershipProjection } from '../../../packages/platform/src/organizations/projection.js';
import { PlatformOrganizationRepository } from '../../../packages/platform/src/organizations/repository.js';
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from '../../../packages/platform/src/team/database.js';
import { readShareLinkDefaults, writeShareLinkDefaults } from '../../../packages/platform/src/team/share-link-defaults.js';
import { createRealPlatformCollaborationTestDatabase } from '../collaboration-test-support.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

const secret = 'fixture-only-rabbit-template-platform-secret';
const deletionSecret = 'fixture-only-rabbit-template-deletion-secret';
const source = { handle: 'template-source', machineId: '8b97cfc9-94c5-4581-9ae8-21b48ea8ec93', runtimeSlot: 'source', clerkUserId: 'user_source' };
const recipient = { handle: 'template-recipient', machineId: 'aa70a7c7-a1ba-41d7-88ef-0c1b2ceec6bc', runtimeSlot: 'selected', clerkUserId: 'user_recipient' };
const wrongSlot = { ...recipient, machineId: 'e0f3cb4d-a1de-44c8-ba63-7d833df4e82f', runtimeSlot: 'other' };
const thirdParty = { handle: 'template-third-party', machineId: 'f5372bc4-dc8f-45bf-bc34-5f8ccdce2530', runtimeSlot: 'selected', clerkUserId: 'user_third_party' };
const ownedOnly = {
  handle: 'template-owned-only', machineId: '23ec40fb-f9fc-40da-aabd-69efd87a4bae',
  runtimeSlot: 'owned', clerkUserId: 'user_new_owned_only',
};
const verifiedCreator = {
  handle: 'actual-clerk-profile', displayName: 'Verified Creator', email: 'creator@example.test',
};
const legacyCreator = {
  handle: 'template-prior-owner', machineId: '4a7b0af0-42e5-4eab-9f81-8b2b22e8d558',
  runtimeSlot: 'prior', clerkUserId: 'user_legacy_without_account',
};
const interruptedCreator = {
  handle: 'template-interrupted-owner', machineId: '6d98bd16-9923-4f90-bd7f-440902c5992b',
  runtimeSlot: 'interrupted', clerkUserId: 'user_interrupted_creator',
};
const template = RabbitTemplateV1Schema.parse({
  schemaVersion: 1,
  character: {
    name: 'Pixel', career: 'Engineer', purpose: 'Check CI', aspirations: ['Keep CI green'],
    look: { colour: 'sky', ears: 'up', eyes: 'pill', accessory: 'headphones' },
    traitChips: ['Tidy'], sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
  },
  autonomyPreference: 'ask_risky', approvalRules: { merge_pr: 'ask' }, triggers: [],
});
const version = { template, sha256: createHash('sha256').update(canonicalRabbitTemplateJson(template)).digest('hex') };
const inventory = '/api/store/v2/rabbit-templates/links';
const team = { kind: 'team', organizationId: 'org_exact' };
const publicAudience = { kind: 'public' };
const expiry = '2026-12-11T00:00:00.000Z';
const asClerk = (ownerId: string) => ({ authorization: `Bearer fixture-session-${ownerId}` });

describe.each(['PGlite', ...(process.env.MATRIX_TEST_POSTGRES_URL ? ['PostgreSQL'] : [])])(
'Store Rabbit template links through the platform mount (%s)', engine => {
  const app = new Hono();
  let db: PlatformDB;
  let stop: () => Promise<void>;
  let clock = new Date('2026-12-10T23:00:00.000Z');
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let orgRepository: PlatformOrganizationRepository;
  let membershipBarrier: ((actorId: string) => Promise<void>) | undefined;
  let defaultsBarrier: (() => Promise<void>) | undefined;
  let creatorLookup: ((signal: AbortSignal) => Promise<typeof verifiedCreator>) | undefined;

  function reconcileTeam(organizationId: string, members: readonly string[], sourceRevision: number) {
    return orgRepository.reconcileOrganization({
      organization: { organizationId, name: 'Template team', slug: organizationId, aiSubmission: 'members',
        sourceUpdatedAt: new Date(sourceRevision) },
      members: members.map(actorId => ({ actorId, membershipId: `orgmem_${actorId}`, role: 'org:member',
        sourceUpdatedAt: new Date(sourceRevision) })),
    }, clock);
  }

  async function setRecipientMembership(state: 'active' | 'removed') {
    const current = await orgRepository.getMembership({ organizationId: team.organizationId, actorId: recipient.clerkUserId });
    const updatedAt = new Date(Math.max(clock.getTime(), (current?.sourceUpdatedAt.getTime() ?? 0) + 1));
    const result = await orgRepository.applyMembership({
      organizationId: team.organizationId, actorId: recipient.clerkUserId,
      membershipId: `orgmem_${recipient.clerkUserId}`, role: 'org:member', state, sourceUpdatedAt: updatedAt,
    });
    expect(result.outcome).toBe('applied');
  }

  beforeAll(async () => {
    if (engine === 'PostgreSQL') {
      const fixture = await createRealPlatformCollaborationTestDatabase();
      const executor = fixture.collaborationDb as unknown as Kysely<PlatformDatabase>;
      db = wrapPlatformDb(executor, executor, runPlatformStartupMigrations(executor), fixture.destroy);
      await db.ready;
    } else {
      ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    }
    const organizationDb = db.kysely as unknown as Kysely<OrganizationPlatformDatabase>;
    await bootstrapPlatformOrganizationDatabase(organizationDb);
    await bootstrapTeamOrgDatabase(db.kysely as unknown as Kysely<TeamOrgDatabase>);
    orgRepository = new PlatformOrganizationRepository(organizationDb, { now: () => clock });
    projection = createOrganizationMembershipProjection({ repository: orgRepository, now: () => clock });
    await reconcileTeam(team.organizationId, [source.clerkUserId, recipient.clerkUserId], 1_000);
    await reconcileTeam('org_other', [thirdParty.clerkUserId], 1_000);
    for (const machine of [source, recipient, thirdParty]) {
      await ensurePlatformUser(db, { clerkId: machine.clerkUserId, handle: machine.handle, displayName: machine.handle,
        email: `${machine.handle}@example.test`, containerId: `clerk:${machine.clerkUserId}` });
    }
    for (const machine of [source, recipient, wrongSlot, thirdParty, ownedOnly, legacyCreator, interruptedCreator]) {
      await insertUserMachine(db, { ...machine, status: 'running', provisionedAt: clock.toISOString() });
    }
    stop = mountMatrixStore(app, {
      db, platformSecret: secret, env: { ACCOUNT_DELETION_SECRET: deletionSecret }, signer: null, seedDrainMs: 10,
      rabbitTemplates: {
        clerkAuth: {
          extractToken: (header) => header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null,
          verify: async (token) => {
            if (token === 'fixture-clerk-service') return { authenticated: true, userId: source.clerkUserId };
            const id = token.slice('fixture-session-'.length);
            if (!token.startsWith('fixture-session-') || ![source, recipient, thirdParty].some(machine => machine.clerkUserId === id)) {
              return { authenticated: false };
            }
            return { authenticated: true, userId: id, sessionId: `sess_fixture_${id}`, tokenExpiresAt: Math.floor(clock.getTime() / 1000) + 60 };
          },
        },
        isCurrentMember: async (input) => {
          const member = await projection.isCurrentMember(input);
          if (member) await membershipBarrier?.(input.actorId);
          return member;
        },
        readDefaults: async (trx, owner) => {
          if (owner === source.clerkUserId) await defaultsBarrier?.();
          return readShareLinkDefaults(trx.kysely as unknown as Kysely<TeamOrgDatabase>, owner);
        },
        readCreatorIdentity: async (_db, actorId, signal) => {
          if (actorId === legacyCreator.clerkUserId) return { ...verifiedCreator, handle: 'verified-legacy-creator' };
          if (actorId === interruptedCreator.clerkUserId) return await creatorLookup?.(signal) ?? null;
          return actorId === ownedOnly.clerkUserId ? verifiedCreator : null;
        },
        now: () => clock,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await stop?.();
    await projection?.shutdown();
    if (db) await destroyTestPlatformDb(db);
  });

  function machineRequest(machine: typeof source, action: 'publish' | 'resolve', body: object, {
    slot = machine.runtimeSlot, token = buildPlatformSyncVerificationToken(machine, secret, 1),
    signal = undefined as AbortSignal | undefined,
  } = {}) {
    const prefix = `/internal/containers/${machine.handle}/store/rabbit-templates/${action}`;
    return app.request(slot ? `${prefix}?runtimeSlot=${slot}` : prefix, {
      method: 'POST', signal, body: JSON.stringify({ runtimeSlot: machine.runtimeSlot, ...body }),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  }

  function publish(clientRequestId: string, settings: object = {}) {
    return machineRequest(source, 'publish', { clientRequestId, version, audience: publicAudience, ...settings });
  }

  async function expectUnavailable(response: Response) {
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: 'not_found' });
  }

  async function readLink(response: Response) {
    expect([200, 201]).toContain(response.status);
    return RabbitTemplatePublishResponseSchema.parse(await response.json()).link;
  }

  it('keeps the verified Clerk profile on the first publish from an owned-only account', async () => {
    expect(await getPlatformUserByClerkId(db, ownedOnly.clerkUserId)).toBeUndefined();
    await readLink(await machineRequest(ownedOnly, 'publish', {
      version, clientRequestId: 'req_verified_creator_profile', audience: publicAudience,
    }));
    expect(await getPlatformUserByClerkId(db, ownedOnly.clerkUserId)).toMatchObject(verifiedCreator);
  });

  it('upgrades a retained generation-one schema and keeps both owned and legacy orphan version bytes', async () => {
    const link = await readLink(await publish('req_legacy_version_migration'));
    await sql`ALTER TABLE store_rabbit_template_links DROP CONSTRAINT store_rabbit_template_links_creator_id_fkey`.execute(db.executor);
    const legacy = '53753c33-26ec-4d00-8d38-fcba908377c2';
    await sql`INSERT INTO store_rabbit_template_links (slug, creator_id, source_machine_id, source_slot,
      client_request_id, request_fingerprint, version_sha256, template_json, title, require_sign_in, created_at)
      SELECT ${legacy}, ${legacyCreator.clerkUserId}, ${legacyCreator.machineId}, ${legacyCreator.runtimeSlot}, client_request_id,
        request_fingerprint, version_sha256, template_json, title, require_sign_in, created_at
      FROM store_rabbit_template_links WHERE slug = ${link.slug}`.execute(db.executor);
    await sql`UPDATE platform_schema_revisions SET generation = 1, fingerprint = 'legacy-generation-one-fingerprint'
      WHERE scope = 'matrix-store-rabbit-templates'`.execute(db.executor);

    await runPlatformStartupMigrations(db.kysely);
    expect((await machineRequest(recipient, 'resolve', { slug: link.slug })).status).toBe(200);
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: legacy }));
    expect(await db.kysely.selectFrom('store_rabbit_template_links').select('template_json').where('slug', '=', legacy)
      .executeTakeFirst()).toEqual({ template_json: canonicalRabbitTemplateJson(version.template) });
    await runPlatformStartupMigrations(db.kysely);
    const retry = await machineRequest(legacyCreator, 'publish', {
      version, clientRequestId: 'req_legacy_version_migration', audience: publicAudience,
    });
    expect(retry.status).toBe(200);
    expect((await readLink(retry)).slug).toBe(legacy);
    expect((await machineRequest(recipient, 'resolve', { slug: legacy })).status).toBe(200);
  });

  it('does not publish if the first creator profile lookup is cancelled', async () => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<AbortSignal>();
    const released = Promise.withResolvers<void>();
    creatorLookup = async signal => {
      entered.resolve(signal);
      await released.promise;
      return verifiedCreator;
    };
    const publishing = machineRequest(interruptedCreator, 'publish', {
      version, clientRequestId: 'req_aborted_creator_lookup', audience: publicAudience,
    }, { signal: controller.signal });
    try {
      const lookupSignal = await Promise.race([entered.promise,
        publishing.then(() => { throw new Error('Expected to reach creator lookup'); })]);
      controller.abort();
      expect(lookupSignal.aborted).toBe(true);
    } finally {
      released.resolve();
      creatorLookup = undefined;
    }
    expect((await publishing).status).toBe(503);
    expect(await getPlatformUserByClerkId(db, interruptedCreator.clerkUserId)).toBeUndefined();
    const row = await db.kysely.selectFrom('store_rabbit_template_links').select('slug')
      .where('client_request_id', '=', 'req_aborted_creator_lookup').executeTakeFirst();
    expect(row).toBeUndefined();
  });

  it('pins the exact contract version and default audience settings, with concurrent idempotent retry', async () => {
    const responses = await Promise.all([publish('req_same_version'), publish('req_same_version')]);
    expect(responses.map(res => res.status).sort()).toEqual([200, 201]);
    const [first, retry] = await Promise.all(responses.map(readLink));
    expect(retry).toEqual(first);
    expect(first).toMatchObject({ version, audience: publicAudience, requireSignIn: true, expiresAt: '2026-12-11T23:00:00.000Z' });
    expect((await publish('req_same_version', { requireSignIn: false })).status).toBe(409);
    expect((await publish('req_bad_digest', { version: { ...version, sha256: 'a'.repeat(64) } })).status).toBe(400);
    expect((await publish('req_spoofed_owner', { ownerId: thirdParty.clerkUserId })).status).toBe(400);

    const opened = await readLink(await publish('req_unsigned_public', { requireSignIn: false, expiresAt: null }));
    expect(opened).toMatchObject({ requireSignIn: false, expiresAt: null });
    for (const slug of [first.slug, opened.slug]) {
      const resolved = await machineRequest(recipient, 'resolve', { slug });
      expect(resolved.status).toBe(200);
      expect(resolved.headers.get('Cache-Control')).toBe('private, no-store');
      expect(RabbitTemplateResolveResponseSchema.parse(await resolved.json())).toEqual({ version });
    }
  });

  it('fails closed if stored template bytes and the immutable digest disagree', async () => {
    const { slug } = await readLink(await publish('req_store_digest_check'));
    const changed = canonicalRabbitTemplateJson({ ...template, character: { ...template.character, purpose: 'Different CI instructions' } });
    await db.kysely.updateTable('store_rabbit_template_links').set({ template_json: changed }).where('slug', '=', slug).execute();
    const response = await machineRequest(recipient, 'resolve', { slug });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'unavailable' });
  });

  it('binds deployment bearer, epoch, query and body to the selected recipient slot', async () => {
    const { slug } = await readLink(await publish('req_bound_slot'));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug }, { token: '' }));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug }, {
      token: buildPlatformSyncVerificationToken(recipient, secret, 2),
    }));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug }, {
      token: buildPlatformSyncVerificationToken(wrongSlot, secret, 1),
    }));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug }, { slot: '' }));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug, runtimeSlot: wrongSlot.runtimeSlot }));
    expect((await machineRequest(recipient, 'resolve', { slug, actorId: source.clerkUserId })).status).toBe(400);
  });

  it('checks the exact current team on publish and on every resolve', async () => {
    await expectUnavailable(await publish('req_unknown_team', { audience: { ...team, organizationId: 'org_other' } }));
    expect((await publish('req_team_unsigned', { audience: team, requireSignIn: false })).status).toBe(400);
    const link = await readLink(await publish('req_team_current', { audience: team, expiresAt: null }));
    expect(link).toMatchObject({ audience: team, requireSignIn: true });
    expect((await machineRequest(recipient, 'resolve', { slug: link.slug })).status).toBe(200);
    await expectUnavailable(await machineRequest(thirdParty, 'resolve', { slug: link.slug }));
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: link.slug }, { token: '' }));
    await setRecipientMembership('removed');
    try {
      await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: link.slug }));
    } finally {
      await setRecipientMembership('active');
    }
  });

  it('will not publish after the selected runtime bearer epoch is revoked', async () => {
    const checked = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    membershipBarrier = async (actorId) => {
      if (actorId !== source.clerkUserId) return;
      checked.resolve();
      await unblock.promise;
    };
    const publishing = publish('req_epoch_revoked_in_flight', { audience: team });
    const machine = db.kysely.updateTable('user_machines').where('machine_id', '=', source.machineId);
    try {
      await checked.promise;
      await machine.set({ runtime_token_epoch: 2 }).execute();
    } finally {
      membershipBarrier = undefined;
      unblock.resolve();
    }
    try {
      await expectUnavailable(await publishing);
      const leaked = await db.kysely.selectFrom('store_rabbit_template_links').select('slug')
        .where('client_request_id', '=', 'req_epoch_revoked_in_flight').executeTakeFirst();
      expect(leaked).toBeUndefined();
    } finally {
      await machine.set({ runtime_token_epoch: 1 }).execute();
    }
  });

  it('rechecks the projected team membership if the recipient leaves during resolution', async () => {
    const link = await readLink(await publish('req_member_leaves_in_flight', { audience: team }));
    const checked = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    membershipBarrier = async (actorId) => {
      if (actorId !== recipient.clerkUserId) return;
      checked.resolve();
      await unblock.promise;
    };
    const resolving = machineRequest(recipient, 'resolve', { slug: link.slug });
    try {
      await checked.promise;
      await setRecipientMembership('removed');
    } finally {
      membershipBarrier = undefined;
      unblock.resolve();
    }
    try { await expectUnavailable(await resolving); }
    finally { await setRecipientMembership('active'); }
  });

  if (engine === 'PostgreSQL') {
    it('holds both authority row locks until the template insert commits', async () => {
      const locked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      defaultsBarrier = async () => {
        locked.resolve();
        await release.promise;
      };
      const publishing = publish('req_held_authority_locks', { audience: team });
      try {
        await Promise.race([locked.promise, publishing.then(() => { throw new Error('Publication should reach the held transaction'); })]);
        await expect(sql`SELECT machine_id FROM user_machines WHERE machine_id = ${source.machineId}
          FOR UPDATE NOWAIT`.execute(db.executor)).rejects.toMatchObject({ code: '55P03' });
        await expect(sql`SELECT actor_id FROM organization_memberships
          WHERE organization_id = ${team.organizationId} AND actor_id = ${source.clerkUserId}
          FOR UPDATE NOWAIT`.execute(db.executor)).rejects.toMatchObject({ code: '55P03' });
      } finally {
        defaultsBarrier = undefined;
        release.resolve();
      }
      expect((await publishing).status).toBe(201);
    });
  }

  it('rolls back publication if team evidence ages out before the transaction commits', async () => {
    const checked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    defaultsBarrier = async () => {
      checked.resolve();
      await release.promise;
    };
    const publishing = publish('req_team_evidence_expired_in_flight', { audience: team });
    const earlier = clock;
    try {
      await Promise.race([checked.promise, publishing.then(() => { throw new Error('Publication should reach defaults inside the transaction'); })]);
      clock = new Date(earlier.getTime() + 61_000);
      release.resolve();
      await expectUnavailable(await publishing);
      const leaked = await db.kysely.selectFrom('store_rabbit_template_links').select('slug')
        .where('client_request_id', '=', 'req_team_evidence_expired_in_flight').executeTakeFirst();
      expect(leaked).toBeUndefined();
    } finally {
      defaultsBarrier = undefined;
      release.resolve();
      clock = earlier;
    }
  });

  it('uses the final deletion deadline even when the recipient began in grace', async () => {
    const link = await readLink(await publish('req_grace_deadline', { expiresAt: null }));
    const deletion = new AccountDeletionRepository(db.kysely, { secret: deletionSecret });
    const job = await deletion.accept({ clerkUserId: recipient.clerkUserId, appleTokens: [] }, false);
    const earlier = clock;
    try {
      expect((await machineRequest(recipient, 'resolve', { slug: link.slug })).status).toBe(200);
      clock = new Date(job.due_at);
      await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: link.slug }));
    } finally {
      clock = earlier;
      await db.kysely.deleteFrom('account_deletion_jobs').where('owner_hash', '=', deletion.ownerHash(recipient.clerkUserId)).execute();
    }
  });

  it('rejects a template title PostgreSQL cannot store before any record is written', async () => {
    const badTemplate = { ...template, character: { ...template.character, name: 'Pixel\u0000Test' } };
    const badVersion = { template: badTemplate, sha256: createHash('sha256').update(canonicalRabbitTemplateJson(badTemplate)).digest('hex') };
    expect((await publish('req_nul_title', { version: badVersion })).status).toBe(400);
  });

  it('returns a generic denial when creator revokes while recipient membership resolves', async () => {
    const link = await readLink(await publish('req_revoke_in_flight', { audience: team }));
    const checked = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    membershipBarrier = async () => {
      checked.resolve();
      await unblock.promise;
    };
    const resolution = machineRequest(recipient, 'resolve', { slug: link.slug });
    try {
      await checked.promise;
      const revoked = await app.request(`${inventory}/${link.slug}`, { method: 'DELETE', headers: asClerk(source.clerkUserId) });
      expect(revoked.status).toBe(204);
    } finally {
      membershipBarrier = undefined;
      unblock.resolve();
    }
    await expectUnavailable(await resolution);
  });

  it('rejects a Clerk-authenticated caller whose proof carries no human session', async () => {
    const headers = { authorization: 'Bearer fixture-clerk-service' };
    const link = await readLink(await publish('req_session_only'));
    expect((await app.request(inventory, { headers })).status).toBe(401);
    expect((await app.request(`${inventory}/${link.slug}`, { method: 'DELETE', headers })).status).toBe(401);
    expect((await machineRequest(recipient, 'resolve', { slug: link.slug })).status).toBe(200);
  });

  it('applies the expiry cutoff and revokes only for the verified interactive creator', async () => {
    const link = await readLink(await publish('req_revoke_me', { expiresAt: expiry }));
    const expiring = await readLink(await publish('req_expiring', { expiresAt: expiry }));
    await readLink(await publish('req_inventory_third_link'));
    const list = await app.request(`${inventory}?limit=2`, { headers: asClerk(source.clerkUserId) });
    expect(list.status).toBe(200);
    expect(list.headers.get('CDN-Cache-Control')).toBe('no-store');
    const page = await list.json();
    expect(page.links.map((row: unknown) => ShareLinkSchema.parse(row))).toHaveLength(2);
    expect(page.links.every((row: { kind: string; title: string }) => row.kind === 'rabbit_template' && row.title === 'Pixel')).toBe(true);
    expect(page.nextCursor).toBeTypeOf('string');
    const next = await app.request(`${inventory}?limit=2&cursor=${page.nextCursor}`, { headers: asClerk(source.clerkUserId) });
    const firstPageIds = page.links.map((row: { id: string }) => row.id);
    expect((await next.json()).links.every((row: { id: string }) => !firstPageIds.includes(row.id))).toBe(true);
    const otherOwner = await app.request(inventory, { headers: asClerk(recipient.clerkUserId) });
    expect(await otherOwner.json()).toEqual({ links: [] });
    expect((await app.request(inventory, { headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(source, secret, 1)}` } })).status).toBe(401);

    const revoke = (owner: string) => app.request(`${inventory}/${link.slug}`, { method: 'DELETE', headers: asClerk(owner) });
    await expectUnavailable(await revoke(recipient.clerkUserId));
    expect((await machineRequest(recipient, 'resolve', { slug: link.slug })).status).toBe(200);
    expect((await revoke(source.clerkUserId)).status).toBe(204);
    expect((await revoke(source.clerkUserId)).status).toBe(204);
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: link.slug }));
    const previousClock = clock;
    clock = new Date(expiry);
    try {
      await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: expiring.slug }));
      const afterExpiry = await app.request(inventory, { headers: asClerk(source.clerkUserId) });
      const { links } = await afterExpiry.json();
      expect(links).toContainEqual(expect.objectContaining({ id: expiring.slug, expiresAt: expiry }));
      expect(links).not.toContainEqual(expect.objectContaining({ id: link.slug }));
    } finally {
      clock = previousClock;
    }
  });

  it('applies Settings defaults only to new links and keeps the original retry', async () => {
    const saved = await readLink(await publish('req_original_defaults'));
    const settings = db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await writeShareLinkDefaults(settings, source.clerkUserId, { expiry: '7d', requireSignIn: false, revision: 0 });
    const retry = await readLink(await publish('req_original_defaults'));
    const newLink = await readLink(await publish('req_new_defaults'));
    const teamLink = await readLink(await publish('req_team_defaults', { audience: team }));
    expect(retry).toEqual(saved);
    expect(newLink).toMatchObject({ requireSignIn: false, expiresAt: '2026-12-17T23:00:00.000Z' });
    expect(teamLink).toMatchObject({ requireSignIn: true, expiresAt: newLink.expiresAt });
  });

  it('keeps account export available and continues across more than 1,000 template links', async () => {
    const link = await readLink(await machineRequest(ownedOnly, 'publish', {
      version, clientRequestId: 'req_export_many_template_links', audience: publicAudience,
    }));
    const before = await db.kysely.selectFrom('store_rabbit_template_links')
      .select(eb => eb.fn.countAll<number>().as('total')).where('creator_id', '=', ownedOnly.clerkUserId).executeTakeFirstOrThrow();
    await sql`INSERT INTO store_rabbit_template_links (slug, creator_id, source_machine_id, source_slot,
      client_request_id, request_fingerprint, version_sha256, template_json, title, require_sign_in, created_at)
      SELECT gen_random_uuid()::text, creator_id, source_machine_id, source_slot,
        'req_export_template_page_' || n, request_fingerprint, version_sha256, template_json, title, require_sign_in, created_at
      FROM store_rabbit_template_links CROSS JOIN generate_series(1, 1000) n WHERE slug = ${link.slug}`.execute(db.executor);
    const data = await exportOwnerPlatformData(db, ownedOnly.clerkUserId);
    expect(data.profile).toContainEqual(expect.objectContaining({ clerk_id: ownedOnly.clerkUserId }));
    const ids = data.rabbitTemplates.map(row => row.slug);
    let cursor = data.rabbitTemplatesNextCursor;
    expect(cursor).toMatch(/^rabbit-template:/);
    const { exportOwnerRabbitTemplateLinksPage } = await import('../../../packages/platform/src/store/rabbit-template-repository.js');
    const cursors = new Set<string>();
    while (cursor) {
      expect(cursors.has(cursor)).toBe(false);
      cursors.add(cursor);
      const page = await exportOwnerRabbitTemplateLinksPage(db, ownedOnly.clerkUserId, cursor);
      ids.push(...page.rabbitTemplates.map(row => row.slug));
      cursor = page.rabbitTemplatesNextCursor;
    }
    expect(ids).toHaveLength(Number(before.total) + 1000);
    expect(ids).toContain(link.slug);
    expect(ids).toHaveLength(new Set(ids).size);
    const otherOwner = await exportOwnerRabbitTemplateLinksPage(db, recipient.clerkUserId, `rabbit-template:${link.slug}`);
    expect(otherOwner.rabbitTemplates.map(row => row.slug)).not.toContain(link.slug);
  });

  it('exports only the creator’s templates and cascades erasure through the existing account row', async () => {
    const make = async (machine: typeof source, id: string) => readLink(await machineRequest(machine, 'publish', {
      version, clientRequestId: id, audience: publicAudience,
    }));
    const live = await make(thirdParty, 'req_erasure_active');
    const old = await make(thirdParty, 'req_erasure_revoked');
    const remaining = await make(recipient, 'req_other_owner_survives');
    const revoked = await app.request(`${inventory}/${old.slug}`, { method: 'DELETE', headers: asClerk(thirdParty.clerkUserId) });
    expect(revoked.status).toBe(204);

    const data = await exportOwnerPlatformData(db, thirdParty.clerkUserId);
    expect(data.rabbitTemplates).toHaveLength(2);
    expect(data.rabbitTemplates).toEqual(expect.arrayContaining([
      expect.objectContaining({ slug: live.slug, version, revokedAt: null }),
      expect.objectContaining({ slug: old.slug, version, revokedAt: expect.any(String) }),
    ]));
    expect(data.rabbitTemplates).not.toContainEqual(expect.objectContaining({ slug: remaining.slug }));

    const deletion = new AccountDeletionRepository(db.kysely, { secret: deletionSecret, now: () => clock });
    await deletion.accept({ clerkUserId: thirdParty.clerkUserId, appleTokens: [] }, true);
    await expectUnavailable(await machineRequest(thirdParty, 'resolve', { slug: remaining.slug }));
    await expectUnavailable(await machineRequest(thirdParty, 'publish', {
      version, clientRequestId: 'req_pending_deletion_publish', audience: publicAudience,
    }));
    // The erasure worker first completes runtime teardown, then deletes platform data.
    await db.kysely.updateTable('user_machines').set({ status: 'deleted', deleted_at: clock.toISOString() })
      .where('machine_id', '=', thirdParty.machineId).execute();
    await eraseOwnerPlatformData(db, thirdParty.clerkUserId, owner => deletion.ownerHash(owner));

    const rows = await db.kysely.selectFrom('store_rabbit_template_links').select('slug')
      .where('slug', 'in', [live.slug, old.slug, remaining.slug]).execute();
    expect(rows).toEqual([{ slug: remaining.slug }]);
    await expectUnavailable(await machineRequest(recipient, 'resolve', { slug: live.slug }));
    expect((await machineRequest(source, 'resolve', { slug: remaining.slug })).status).toBe(200);
  });
});
