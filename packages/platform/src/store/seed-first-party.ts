import { firstPartyListingFromGalleryApp } from '@matrix-os/contracts/store';
import type { GalleryApp } from '@matrix-os/contracts/app-gallery';
import type { PlatformDB } from '../db.js';

export const MATRIX_PUBLISHER_ID = 'matrix';
const SEED_AT = '2026-12-01T00:00:00.000Z';

/**
 * Seeds the bundled gallery starters as live "Made by Matrix" listings (R-BR-5).
 * Idempotent: every insert is ON CONFLICT, and counts and ratings are never reset.
 */
export async function seedFirstPartyListings(db: PlatformDB, apps: readonly GalleryApp[]): Promise<number> {
  return db.transaction(async trx => {
    await trx.executor.insertInto('store_publishers')
      .values({ id: MATRIX_PUBLISHER_ID, owner_clerk_id: null, display_name: 'Matrix', kind: 'matrix', org_id: null, created_at: SEED_AT })
      .onConflict(oc => oc.column('id').doNothing())
      .execute();
    for (const app of apps) {
      const listing = firstPartyListingFromGalleryApp(app, SEED_AT);
      const versionId = `${listing.id}@${listing.version}`;
      await trx.executor.insertInto('store_listings').values({
        id: listing.id, publisher_id: MATRIX_PUBLISHER_ID, slug: listing.slug, kind: 'app', name: listing.name,
        tagline: listing.tagline, description: listing.description, category: listing.category,
        icon: JSON.stringify(listing.icon), accent: listing.accent ?? null, works_with: JSON.stringify(listing.worksWith),
        works_with_names: listing.worksWith.map(s => s.name).join(' '), highlights: JSON.stringify(listing.highlights),
        first_party: true, visibility: 'public', org_id: null, link_token_hash: null, status: 'live', live_version_id: versionId,
        published_at: SEED_AT, created_at: SEED_AT, updated_at: SEED_AT,
      }).onConflict(oc => oc.column('id').doUpdateSet(eb => ({
        name: eb.ref('excluded.name'), tagline: eb.ref('excluded.tagline'), description: eb.ref('excluded.description'),
        category: eb.ref('excluded.category'), icon: eb.ref('excluded.icon'), works_with: eb.ref('excluded.works_with'),
        works_with_names: eb.ref('excluded.works_with_names'), highlights: eb.ref('excluded.highlights'),
      }))).execute();
      await trx.executor.insertInto('store_listing_versions').values({
        id: versionId, listing_id: listing.id, version: listing.version, manifest: '{}', capabilities: JSON.stringify(listing.worksWith),
        risk: 'low', state: 'live', submitted_at: SEED_AT, decided_at: SEED_AT, min_matrix_version: null, artifact_sha256: null,
        artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null,
      }).onConflict(oc => oc.column('id').doNothing()).execute();
    }
    return apps.length;
  });
}
