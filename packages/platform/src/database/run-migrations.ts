import { migratePreviewPairPublisher } from "../preview-pair/migration.js";
import { GOOGLE_TRACKING_REVISION } from '../billing/google-tracking-revision.js';
import { migrateGooglePurchases } from '../billing/google-tracking-migration.js';
import type { Kysely } from 'kysely';
import { migrateSites, SITES_SCHEMA_REVISION } from '../sites/migration.js';
import { migrateSiteSocial } from '../sites/social-migration.js';
import type { PlatformDatabase } from '../db.js';
import { runPlatformMigration } from '../migration-runner.js';
import { PLATFORM_SCHEMA_REVISION } from './migration-revision.js';
import { assertFundedConservativeFence, migrateFundedConservativeFence, FUNDED_CONSERVATIVE_FENCE_SCOPE } from "./funded-conservative-fence.js";
import { FUNDED_CONSERVATIVE_FENCE_REVISION } from "./funded-conservative-fence-revision.js";
import { migratePlatformSchema } from './migrate.js';
import { migrateOwnedMachines, OWNED_MACHINES_SCHEMA_REVISION } from '../owned-machines/migration.js';
import { migrateFundedProbeCache } from "./funded-probe-cache-migration.js";
import { FUNDED_PROBE_CACHE_REVISION } from "./funded-probe-cache-revision.js";
import { migrateAiFundedPricing } from './funded-pricing-review-migration.js';
import { FUNDED_PRICING_REVIEW_REVISION } from './funded-pricing-review-revision.js';
import { migrateWhatsApp } from './migrations/whatsapp.js';
import { WHATSAPP_SCHEMA_REVISION } from './whatsapp-migration-revision.js';
import { migrateMessagingV2 } from './migrations/messaging-v2.js';
import { MESSAGING_V2_SCHEMA_REVISION } from './messaging-v2-migration-revision.js';
import { DISCOVERY_PUBLIC_SCHEMA_REVISION, migrateDiscoveryPublic } from '../discovery/migration.js';
import { migrateStudioRail, STUDIO_RAIL_SCHEMA_REVISION } from '../studio-rail/migration.js';
import { migrateStudioUi, STUDIO_UI_SCHEMA_REVISION } from '../studio-ui/migration.js';
import { migrateStudioAttention, STUDIO_ATTENTION_SCHEMA_REVISION } from '../studio-attention/migration.js';
import { COMPUTER_IDENTITIES_SCHEMA_REVISION, migrateComputerIdentities } from '../computer-identities/migration.js';
import { migrateAcademy } from '../academy/migration.js';
import { ACADEMY_SCHEMA_REVISION } from '../academy/migration-revision.js';
import { migrateStoreSchema } from '../store/migration.js';
import { MATRIX_STORE_SCHEMA_REVISION } from '../store/migration-revision.js';
import { migrateStoreRabbitTemplates, RABBIT_TEMPLATE_SCHEMA_SCOPE } from '../store/rabbit-template-migration.js';
import { RABBIT_TEMPLATE_SCHEMA_REVISION } from '../store/rabbit-template-migration-revision.js';

import { migratePlatformExternalActions } from '../public-api/external-action-log.js';
import { migrateApiTokenRevocations } from '../api-tokens/revocation-queue.js';

export async function runPlatformStartupMigrations(db: Kysely<PlatformDatabase>): Promise<void> {
  await runPlatformMigration(db, migratePlatformSchema, {
    revision: PLATFORM_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateStoreSchema, {
    scope: 'matrix-store', revision: MATRIX_STORE_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateStoreRabbitTemplates, {
    scope: RABBIT_TEMPLATE_SCHEMA_SCOPE, revision: RABBIT_TEMPLATE_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  // Spec 2707: owned machines widen user_machines checks, so they follow core.
  await runPlatformMigration(db, migrateOwnedMachines, {
    scope: 'owned-machines', revision: OWNED_MACHINES_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateFundedConservativeFence, {
    scope: FUNDED_CONSERVATIVE_FENCE_SCOPE, revision: FUNDED_CONSERVATIVE_FENCE_REVISION, deadlockAttempts: 12,
  });
  // Always inspect the actual binding/body, including when its marker skips DDL.
  await assertFundedConservativeFence(db);
  await runPlatformMigration(db, migrateAiFundedPricing, {
    scope: 'funded-pricing-review', revision: FUNDED_PRICING_REVIEW_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateFundedProbeCache, {
    scope: 'funded-probe-cache', revision: FUNDED_PROBE_CACHE_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateGooglePurchases, { scope: 'billing-google-purchases', revision: GOOGLE_TRACKING_REVISION, deadlockAttempts: 12 });
  await runPlatformMigration(db, migrateSites, {
    scope: 'sites', revision: SITES_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  // Own scope: adding preview columns never moves the shared `sites` marker, so
  // concurrently serving revisions and traffic rollbacks keep reading the same one.
  await runPlatformMigration(db, migrateSiteSocial, {
    scope: 'sites-social', revision: { generation: 1, fingerprint: 'public-app-sites-social-previews-v1' }, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migratePreviewPairPublisher, {
    scope: 'preview-pairs', revision: { generation: 5, fingerprint: 'collaboration-preview-pair-publisher-v5' }, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migratePlatformExternalActions, {
    scope: 'platform-external-actions', revision: { generation: 1, fingerprint: 'platform-external-action-log-v1' }, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateApiTokenRevocations, {
    scope: 'api-token-revocations', revision: { generation: 1, fingerprint: 'api-token-revocation-jobs-v1' }, deadlockAttempts: 12,
  });
  // A preview may have recorded a newer core generation without this channel.
  // Keep its core marker intact while independently ensuring our channel schema.
  await runPlatformMigration(db, migrateWhatsApp, {
    scope: 'whatsapp', revision: WHATSAPP_SCHEMA_REVISION, deadlockAttempts: 12,
  });
  await runPlatformMigration(db, migrateMessagingV2, { scope: 'messaging-v2', revision: MESSAGING_V2_SCHEMA_REVISION, deadlockAttempts: 12 });
  await runPlatformMigration(db, migrateDiscoveryPublic, { scope: 'discovery-public', revision: DISCOVERY_PUBLIC_SCHEMA_REVISION, deadlockAttempts: 12 });
  // D66: the signed-in owner's Studio rail, in its own scope so it never moves another marker.
  await runPlatformMigration(db, migrateStudioRail, { scope: 'studio-rail', revision: STUDIO_RAIL_SCHEMA_REVISION, deadlockAttempts: 12 });
  await runPlatformMigration(db, migrateStudioUi, { scope: 'studio-ui', revision: STUDIO_UI_SCHEMA_REVISION, deadlockAttempts: 12 });
  await runPlatformMigration(db, migrateStudioAttention, { scope: 'studio-attention', revision: STUDIO_ATTENTION_SCHEMA_REVISION, deadlockAttempts: 12 });
  await runPlatformMigration(db, migrateComputerIdentities, { scope: 'computer-identities', revision: COMPUTER_IDENTITIES_SCHEMA_REVISION, deadlockAttempts: 12 });
  // Spec 2796 (WS-18 Academy): independent scope so pre-Academy core-82 databases install Academy tables without bumping core.
  await runPlatformMigration(db, migrateAcademy, { scope: 'academy', revision: ACADEMY_SCHEMA_REVISION, deadlockAttempts: 12 });
}
