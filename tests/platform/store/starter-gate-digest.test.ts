import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { StoreOrgGateAnswerSchema, firstPartyListingFromGalleryApp } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { orgInstallGate } from '../../../packages/platform/src/store/org-store.js';
import { seedFirstPartyListings } from '../../../packages/platform/src/store/seed-first-party.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { starterRelease } from '../../../packages/gateway/src/store/scope-digest.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * ENG-764 Codex r9 P1-1. Outcome: an org's answer for a Made by Matrix app is about the access
 * the computer is about to grant, or it is no answer.
 * Fault: the computer asked about the listing id and granted from its bundled catalog, while the
 * platform judged the release it had stored. A host bundle that added a scope to a starter was
 * cleared on the stored, smaller set (reseeding leaves the stored `1.0.0` release as it is).
 *
 * Both sides are the real ones: the gateway's digest of its bundled starter, the platform's seed
 * and its gate.
 */
type Starter = Parameters<typeof firstPartyListingFromGalleryApp>[0];
const folio: Starter = { id: 'folio', name: 'Folio', category: 'Finance', description: 'A ledger', tagline: 'Your spending', icon: 'wallet', accent: 'forest', services: [{ id: 'notion', name: 'Notion', actions: ['list_pages'] }], highlights: [] };
/** The same starter in a later host bundle: it now also sends mail. */
const folioWithMail: Starter = { ...folio, services: [...folio.services, { id: 'gmail', name: 'Gmail', actions: ['send_email'] }] };
const bundled = (app: Starter) => starterRelease(firstPartyListingFromGalleryApp(app, '2026-12-01T00:00:00.000Z'));

let db: PlatformDB;
beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await bootstrapPlatformOrganizationDatabase(db.kysely as never);
  await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES ('org_acme', 'Acme Studio', 'acme', 'members', 'active', now())`.execute(db.executor);
  await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES ('org_acme', 'user_maya', 'm_maya', 'org:member', 'active', 1, now())`.execute(db.executor);
  await seedFirstPartyListings(db, [folio] as never);
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

const gate = (release: { versionId: string; scopesDigest: string }) => orgInstallGate(db, 'user_maya', 'org_acme', 'matrix:folio', release.versionId, release.scopesDigest);

describe('the org gate for a bundled starter is bound to the scope set the computer grants', () => {
  it('answers for the starter the platform has stored, and says which scope set it judged', async () => {
    const release = bundled(folio);
    expect(release.versionId).toBe('matrix:folio@1.0.0');
    const answer = StoreOrgGateAnswerSchema.parse(await gate(release));
    expect(answer).toEqual({ decision: 'instant', risk: 'low', reasons: [], versionId: 'matrix:folio@1.0.0', scopesDigest: release.scopesDigest });
  });

  it('refuses a bundle whose starter declares another scope set, also after the platform is reseeded with it', async () => {
    const release = bundled(folioWithMail);
    expect(release.scopesDigest).not.toBe(bundled(folio).scopesDigest);
    await expect(gate(release)).rejects.toMatchObject({ code: 'conflict' });
    // The stored 1.0.0 release is kept by a reseed: the gate still judges the smaller set, so it still refuses.
    await seedFirstPartyListings(db, [folioWithMail] as never);
    await expect(gate(release)).rejects.toMatchObject({ code: 'conflict' });
    // The bundle that matches the stored release is still answered.
    expect((await gate(bundled(folio))).decision).toBe('instant');
  });

  it('a computer that names no scope set gets the answer it always got', async () => {
    expect(await orgInstallGate(db, 'user_maya', 'org_acme', 'matrix:folio')).toEqual({ decision: 'instant', risk: 'low', reasons: [], versionId: 'matrix:folio@1.0.0' });
  });
});
