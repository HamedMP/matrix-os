import { migrateAccountDeletion } from './migrations/account-deletion.js';
import type { PlatformMigrationExecutor } from './migration-types.js';
import { migrateIdentity } from './migrations/identity.js';
import { migrateUserMachines } from './migrations/user-machines.js';
import { migrateMetalHosts } from './migrations/metal-hosts.js';
import { migrateAiFunded } from './migrations/ai-funded.js';
import { migrateAiCreditHistory } from './migrations/ai-credit-history.js';
import { migrateSpeech } from './migrations/speech.js';
import { migrateProvisioningJobs } from './migrations/provisioning-jobs.js';
import { migrateCheckout } from './migrations/checkout.js';
import { migrateOnboarding } from './migrations/onboarding.js';
import { migrateBilling } from './migrations/billing.js';
import { migrateHostBundles } from './migrations/host-bundles.js';
import { migrateGoldenSnapshots } from './migrations/golden-snapshots.js';
import { migrateProviderDeletion } from './migrations/provider-deletion.js';
import { migrateDirectoryAndSocial } from './migrations/directory-and-social.js';
import { migratePreviewDrive } from './migrations/preview-drive.js';
import { migrateFreeOwnerCompensations, migrateFreeTier, migrateFreeTierAdmissionRefusals } from './migrations/free-tier.js';
import { migrateMetalSleep } from './migrations/metal-sleep.js';
import { migrateFreeFunding } from './migrations/free-funding.js';
import { migrateOnboardingGuardian } from './migrations/onboarding-guardian.js';
import { migrateMatrixStore } from './migrations/matrix-store.js';
import { migrateGrowth } from './migrations/growth.js';
import { migrateAcademy } from './migrations/academy.js';
import { migrateLifecycle } from './migrations/lifecycle.js';

export interface PlatformMigrationStep {
  readonly name: string;
  readonly run: (db: PlatformMigrationExecutor) => Promise<void>;
}

/**
 * Ordered platform schema registration. The steps run sequentially inside the
 * single advisory-locked transaction that migration-runner.ts opens; the order
 * is the original db.ts migrateSchema order and must not be reordered because
 * later steps ALTER tables created by earlier ones.
 */
export const PLATFORM_MIGRATION_STEPS: readonly PlatformMigrationStep[] = [
  { name: 'identity', run: migrateIdentity },
  { name: 'metal-hosts', run: migrateMetalHosts },
  { name: 'user-machines', run: migrateUserMachines },
  { name: 'ai-funded', run: migrateAiFunded },
  { name: 'ai-credit-history', run: migrateAiCreditHistory },
  { name: 'speech', run: migrateSpeech },
  { name: 'provisioning-jobs', run: migrateProvisioningJobs },
  { name: 'checkout', run: migrateCheckout },
  { name: 'onboarding', run: migrateOnboarding },
  { name: 'billing', run: migrateBilling },
  { name: 'host-bundles', run: migrateHostBundles },
  { name: 'golden-snapshots', run: migrateGoldenSnapshots },
  { name: 'provider-deletion', run: migrateProviderDeletion },
  { name: 'directory-and-social', run: migrateDirectoryAndSocial },
  { name: 'preview-drive', run: migratePreviewDrive },
  { name: 'account-deletion', run: migrateAccountDeletion },
  { name: 'free-tier', run: migrateFreeTier },
  { name: 'metal-sleep', run: migrateMetalSleep },
  { name: 'free-funding', run: migrateFreeFunding },
  { name: 'free-owner-compensations', run: migrateFreeOwnerCompensations },
  { name: 'free-tier-admission-refusals', run: migrateFreeTierAdmissionRefusals },
  { name: 'onboarding-guardian', run: migrateOnboardingGuardian },
  { name: 'matrix-store', run: migrateMatrixStore },
  { name: 'growth', run: migrateGrowth },
  { name: 'lifecycle', run: migrateLifecycle },
  { name: 'academy', run: migrateAcademy },
];

export async function migratePlatformSchema(db: PlatformMigrationExecutor): Promise<void> {
  for (const step of PLATFORM_MIGRATION_STEPS) {
    await step.run(db);
  }
}

export type { PlatformMigrationExecutor } from './migration-types.js';
