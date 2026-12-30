import { fundedPlatformOrigin, isAdmittedFundedOriginPair } from './funded-host-activation.js';
import {
  DEFAULT_GOLDEN_SNAPSHOT_CALLBACK_DEADLINE_MS,
  DEFAULT_GOLDEN_SNAPSHOT_FRESHNESS_MAX_AGE_MS,
  GoldenSnapshotBuildArchitectureSchema,
  GoldenSnapshotRuntimeConfigSchema,
  type GoldenSnapshotRuntimeConfig,
} from './golden-snapshot-schema.js';

/**
 * How long a new runtime's first boot may take to register. Clean-image
 * bootstrap allows 15 minutes for the host bundle download and 30 minutes for
 * prerequisite preparation before Gateway can register, plus a bounded buffer
 * for the remaining host setup and reconciliation.
 */
export const CUSTOMER_VPS_REGISTRATION_TOKEN_TTL_MS = 60 * 60 * 1000;

/** Builds of one runtime slot before a failed first build is no longer rebuilt (`retry_exhausted`). */
export const CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS = 3;

export interface CustomerVpsConfig {
  hetznerApiToken: string;
  location: string;
  serverType: string;
  /** Hetzner type for new preview machines (ENG-563); see resolvePreviewServerType. */
  previewServerType: string;
  image: string;
  sshKeyName?: string;
  /** Separate operator key used only for the matrix-support guest account. */
  supportPublicKey?: string;
  imageVersion: string;
  hostBundleUrl: string;
  hostBundleUrlOverride?: boolean;
  platformRegisterUrl: string;
  platformSecret: string;
  r2PrefixRoot: string;
  posthogToken: string;
  posthogProjectToken: string;
  posthogHost: string;
  posthogPublicHost: string;
  posthogApiHost: string;
  fundedAiEnabled: boolean;
  fundedAiRelayUrl: string;
  /** Platform origin that forms a reviewed pair with the relay; absent when the two are not a reviewed pair. */
  fundedAiPlatformOrigin?: string;
  platformSpeechEnabled: boolean;
  /** Spec 635: new computers are offered the Get started wizard. */
  getStartedEnabled: boolean;
  provisionEtaSeconds: number;
  registrationTokenTtlMs: number;
  reconciliationBatchSize: number;
  reconciliationStaleAfterMs: number;
  maxProvisionAttempts: number;
  previewProvisioningLimit: number;
  /** Active Private Previews one owner may hold (spec 537 P4). */
  privatePreviewLimit: number;
  goldenSnapshots: GoldenSnapshotRuntimeConfig;
}

const DEFAULT_POSTHOG_PUBLIC_HOST = 'https://eu.posthog.com';
const DEFAULT_PREVIEW_PROVISIONING_LIMIT = 24;
const MAX_PREVIEW_PROVISIONING_LIMIT = 48;
const DEFAULT_PRIVATE_PREVIEW_LIMIT = 8;
const MAX_PRIVATE_PREVIEW_LIMIT = 16;

function numberFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function boundedIntegerFromEnv(value: string | undefined, fallback: number, maximum: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : fallback;
}

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function enabledFromEnv(value: string | undefined): boolean {
  return value === 'true';
}

const DEFAULT_PREVIEW_SERVER_TYPE = 'cx23';
const PREVIEW_SERVER_TYPE_PATTERN = /^[a-z]{2,4}[0-9]{2,3}$/;
// Hetzner offers cx23 only in these EU locations.
const PREVIEW_SERVER_TYPE_LOCATIONS: ReadonlySet<string> = new Set(['fsn1', 'hel1', 'nbg1']);

function previewServerTypeFromEnv(value: string | undefined): string {
  return value !== undefined && PREVIEW_SERVER_TYPE_PATTERN.test(value) ? value : DEFAULT_PREVIEW_SERVER_TYPE;
}

/**
 * Server type for a new shared, pair, or Private Preview machine. Elsewhere
 * the customer type is used so creation does not fail at Hetzner. Existing
 * machines keep their stored type.
 */
export function resolvePreviewServerType(
  config: Pick<CustomerVpsConfig, 'previewServerType' | 'serverType'>,
  location: string,
): string {
  return PREVIEW_SERVER_TYPE_LOCATIONS.has(location) ? config.previewServerType : config.serverType;
}

function fundedAiRuntimeFromEnv(env: NodeJS.ProcessEnv): Pick<
  CustomerVpsConfig, 'fundedAiEnabled' | 'fundedAiRelayUrl' | 'fundedAiPlatformOrigin'
> {
  if (!enabledFromEnv(env.MATRIX_FUNDED_AI_RUNTIME_ENABLED)) {
    return { fundedAiEnabled: false, fundedAiRelayUrl: '' };
  }
  const raw = env.MATRIX_FUNDED_AI_RELAY_URL ?? '';
  if (!raw || raw.length > 2_048 || !/^[A-Za-z0-9:/._~%\[\]-]+$/.test(raw)) {
    throw new Error('Funded AI runtime is misconfigured');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error('Funded AI runtime is misconfigured');
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Funded AI runtime is misconfigured');
  }
  const fundedAiRelayUrl = url.toString().replace(/\/$/, '');
  const platformOrigin = fundedPlatformOrigin(env);
  return {
    fundedAiEnabled: true,
    fundedAiRelayUrl,
    ...(platformOrigin !== null && isAdmittedFundedOriginPair(platformOrigin, fundedAiRelayUrl)
      ? { fundedAiPlatformOrigin: platformOrigin } : {}),
  };
}

export function loadCustomerVpsConfig(env: NodeJS.ProcessEnv = process.env): CustomerVpsConfig {
  const platformUrl = env.PLATFORM_PUBLIC_URL ?? `http://localhost:${env.PLATFORM_PORT ?? 9000}`;
  const imageVersion = env.CUSTOMER_VPS_IMAGE_VERSION ?? 'stable';
  const bundleBaseUrl = (env.MATRIX_HOST_BUNDLE_BASE_URL ?? platformUrl).replace(/\/$/, '');
  const snapshotBaseImage = env.GOLDEN_SNAPSHOT_BASE_IMAGE || env.HETZNER_IMAGE || 'ubuntu-24.04';
  const snapshotArchitecture = GoldenSnapshotBuildArchitectureSchema.parse(
    env.GOLDEN_SNAPSHOT_ARCHITECTURE ?? 'x86',
  );
  const fundedAiRuntime = fundedAiRuntimeFromEnv(env);
  return {
    hetznerApiToken: env.HETZNER_API_TOKEN ?? '',
    location: env.HETZNER_LOCATION ?? 'nbg1',
    serverType: env.HETZNER_SERVER_TYPE ?? 'cpx22',
    previewServerType: previewServerTypeFromEnv(env.CUSTOMER_VPS_PREVIEW_SERVER_TYPE),
    image: env.HETZNER_IMAGE ?? 'ubuntu-24.04',
    sshKeyName: env.HETZNER_SSH_KEY_NAME || undefined,
    supportPublicKey: env.MATRIX_SUPPORT_SSH_PUBLIC_KEY || undefined,
    imageVersion,
    hostBundleUrl:
      env.MATRIX_HOST_BUNDLE_URL ??
      `${bundleBaseUrl}/system-bundles/${encodeURIComponent(imageVersion)}/matrix-host-bundle.tar.gz`,
    hostBundleUrlOverride: Boolean(env.MATRIX_HOST_BUNDLE_URL),
    platformRegisterUrl: `${platformUrl.replace(/\/$/, '')}/vps/register`,
    platformSecret: env.PLATFORM_SECRET ?? '',
    r2PrefixRoot: env.R2_PREFIX_ROOT ?? 'matrixos-sync',
    posthogToken: env.POSTHOG_TOKEN ?? env.NEXT_PUBLIC_POSTHOG_KEY ?? '',
    posthogProjectToken:
      env.POSTHOG_PROJECT_TOKEN ??
      env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ??
      env.POSTHOG_TOKEN ??
      env.NEXT_PUBLIC_POSTHOG_KEY ??
      '',
    posthogHost: env.POSTHOG_HOST ?? env.NEXT_PUBLIC_POSTHOG_HOST ?? '',
    posthogPublicHost: env.NEXT_PUBLIC_POSTHOG_HOST ?? DEFAULT_POSTHOG_PUBLIC_HOST,
    posthogApiHost: env.NEXT_PUBLIC_POSTHOG_API_HOST ?? '',
    ...fundedAiRuntime,
    platformSpeechEnabled: enabledFromEnv(env.MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED),
    // Kill switch only: new computers are seeded by default and the PostHog flag decides who sees the wizard.
    getStartedEnabled: env.MATRIX_GET_STARTED_ENABLED !== 'false',
    provisionEtaSeconds: numberFromEnv(env.CUSTOMER_VPS_PROVISION_ETA_SECONDS, 90),
    registrationTokenTtlMs: CUSTOMER_VPS_REGISTRATION_TOKEN_TTL_MS,
    reconciliationBatchSize: numberFromEnv(env.CUSTOMER_VPS_RECONCILIATION_BATCH_SIZE, 50),
    reconciliationStaleAfterMs: numberFromEnv(env.CUSTOMER_VPS_RECONCILIATION_STALE_AFTER_MS, 10 * 60 * 1000),
    maxProvisionAttempts: numberFromEnv(env.CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS, CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS),
    previewProvisioningLimit: boundedIntegerFromEnv(
      env.CUSTOMER_VPS_PREVIEW_PROVISIONING_LIMIT,
      DEFAULT_PREVIEW_PROVISIONING_LIMIT,
      MAX_PREVIEW_PROVISIONING_LIMIT,
    ),
    privatePreviewLimit: boundedIntegerFromEnv(
      env.MATRIX_PRIVATE_PREVIEW_LIMIT,
      DEFAULT_PRIVATE_PREVIEW_LIMIT,
      MAX_PRIVATE_PREVIEW_LIMIT,
    ),
    goldenSnapshots: GoldenSnapshotRuntimeConfigSchema.parse({
      enabled: enabledFromEnv(env.GOLDEN_SNAPSHOTS_ENABLED),
      buildsEnabled: enabledFromEnv(env.GOLDEN_SNAPSHOT_BUILDS_ENABLED),
      rolloutPercent: boundedInteger(env.GOLDEN_SNAPSHOT_ROLLOUT_PERCENT, 0, 0, 100),
      serverType: env.GOLDEN_SNAPSHOT_SERVER_TYPE ?? 'cx23',
      compatibility: {
        provider: 'hetzner',
        architecture: snapshotArchitecture,
        region: env.GOLDEN_SNAPSHOT_REGION ?? 'eu-central',
        baseImage: snapshotBaseImage,
        baseGeneration: env.GOLDEN_SNAPSHOT_BASE_GENERATION ?? `${snapshotBaseImage}-v1`,
        bootMode: env.GOLDEN_SNAPSHOT_BOOT_MODE ?? 'bios',
        activationAbi: env.GOLDEN_SNAPSHOT_ACTIVATION_ABI ?? 'host-v1',
        minimumDiskGb: boundedInteger(env.GOLDEN_SNAPSHOT_MINIMUM_DISK_GB, 40, 1, 2_048),
      },
      maxBuildAttempts: boundedInteger(env.GOLDEN_SNAPSHOT_MAX_BUILD_ATTEMPTS, 5, 1, 10),
      maxConcurrentBuilds: boundedInteger(env.GOLDEN_SNAPSHOT_MAX_CONCURRENT_BUILDS, 2, 1, 10),
      buildLeaseMs: boundedInteger(env.GOLDEN_SNAPSHOT_BUILD_LEASE_MS, 5 * 60 * 1000, 60_000, 30 * 60 * 1000),
      provisioningLeaseMs: boundedInteger(
        env.GOLDEN_SNAPSHOT_PROVISIONING_LEASE_MS,
        10 * 60 * 1000,
        60_000,
        30 * 60 * 1000,
      ),
      callbackDeadlineMs: boundedInteger(
        env.GOLDEN_SNAPSHOT_CALLBACK_DEADLINE_MS,
        DEFAULT_GOLDEN_SNAPSHOT_CALLBACK_DEADLINE_MS,
        60_000,
        60 * 60 * 1000,
      ),
      retentionLimit: boundedInteger(env.GOLDEN_SNAPSHOT_RETENTION_LIMIT, 20, 1, 29),
      freshnessMaxAgeMs: boundedInteger(
        env.GOLDEN_SNAPSHOT_FRESHNESS_MAX_AGE_MS,
        DEFAULT_GOLDEN_SNAPSHOT_FRESHNESS_MAX_AGE_MS,
        60_000,
        365 * 24 * 60 * 60 * 1000,
      ),
      testModeTtlMs: boundedInteger(
        env.GOLDEN_SNAPSHOT_TEST_MODE_TTL_MS,
        24 * 60 * 60 * 1000,
        60_000,
        30 * 24 * 60 * 60 * 1000,
      ),
      auditRetentionMs: boundedInteger(
        env.GOLDEN_SNAPSHOT_AUDIT_RETENTION_MS,
        90 * 24 * 60 * 60 * 1000,
        24 * 60 * 60 * 1000,
        365 * 24 * 60 * 60 * 1000,
      ),
      reconciliationBatchSize: boundedInteger(env.GOLDEN_SNAPSHOT_RECONCILIATION_BATCH_SIZE, 25, 1, 100),
    }),
  };
}
